import { type Rule } from '../engine.js';
import { arg, commands, count, daysSince, perRegion, regionArg, sumOrNull } from '../helpers.js';
import { METRIC_DAYS } from '../inventory.js';
import { isNonProduction } from './cost.js';

const running = { state: 'running' } as const;

export const reliabilityRules: Rule[] = [
  {
    id: 'rds-single-zone',
    pillar: 'reliability',
    severity: 'medium',
    effort: 'low',
    risk: 'low',
    confidence: 'medium',
    needs: ['databases'],
    report: 'each',
    title: () => 'Give a database a standby copy',
    why: 'If the data centre of this database has a problem, the database is down until it is repaired or restored.',
    check:
      'RDS databases, outside clusters, without Multi-AZ. Databases tagged or named as test systems are left out.',
    steps: [
      'Decide how much downtime the application can accept.',
      'Turn on Multi-AZ in a quiet period. This about doubles the cost of the database.',
    ],
    command: (h) =>
      commands(
        h,
        (d) =>
          `aws rds modify-db-instance --db-instance-identifier ${arg(d.id, 'database')} --multi-az ${regionArg(d)}`,
      ),
    find: (ctx) =>
      perRegion(ctx, (r) =>
        r.databases
          .filter(
            (d) => !d.multiZone && !d.cluster && !isNonProduction({ name: d.id, tags: d.tags }),
          )
          .map((d) => ({
            id: d.id,
            name: d.id,
            title: `Give database ${d.id} a standby copy`,
            note: `${d.engine}, ${d.type}, in one data centre`,
            saving: null,
          })),
      ),
  },
  {
    id: 'rds-backups',
    pillar: 'reliability',
    severity: 'high',
    effort: 'low',
    risk: 'low',
    confidence: 'high',
    needs: ['databases'],
    report: 'together',
    title: (h) => `Keep backups for at least 7 days on ${count(h.length, 'database')}`,
    why: 'A mistake in the data is often noticed days later. By then a short backup history no longer helps.',
    check: 'RDS databases with automatic backups off or kept for fewer than 7 days.',
    steps: ['Set the backup retention to 7 days or more.', 'Practise a restore once.'],
    command: (h) =>
      commands(
        h,
        (d) =>
          `aws rds modify-db-instance --db-instance-identifier ${arg(d.id, 'database')} --backup-retention-period 7 ${regionArg(d)}`,
      ),
    find: (ctx) =>
      perRegion(ctx, (r) =>
        r.databases
          .filter((d) => d.backupDays < 7 && !d.cluster)
          .map((d) => ({
            id: d.id,
            name: d.id,
            note: d.backupDays === 0 ? 'Automatic backups are off' : `Kept for ${count(d.backupDays, 'day')}`, // prettier-ignore
            saving: null,
          })),
      ),
  },
  {
    id: 'ec2-no-backup',
    pillar: 'reliability',
    severity: 'high',
    effort: 'low',
    risk: 'low',
    confidence: 'medium',
    needs: ['instances', 'snapshots'],
    report: 'together',
    title: (h) => `Back up ${count(h.length, 'server')} with no recent backup`,
    why: 'If a disk fails or someone deletes data, what is not backed up is lost.',
    check:
      'Running servers with a disk that has no snapshot from the last 7 days. Backups made by other tools, inside the server, are not visible to this check.',
    steps: [
      'Create a backup plan in AWS Backup, or a Data Lifecycle Manager policy, that runs every day.',
      'Set how long backups are kept, so they do not pile up.',
      'Practise a restore once.',
    ],
    find: (ctx) =>
      perRegion(ctx, (r) => {
        const recent = new Set(
          r.snapshots.filter((s) => daysSince(s.startedAt, ctx.now) <= 7).map((s) => s.volumeId),
        );
        return r.instances
          .filter((i) => i.state === running.state && !i.spot)
          .map((i) => ({ i, missing: i.volumeIds.filter((v) => !recent.has(v)).length }))
          .filter(({ missing }) => missing > 0)
          .map(({ i, missing }) => ({
            id: i.id,
            name: i.name,
            note: `${String(missing)} of ${count(i.volumeIds.length, 'disk')} without a snapshot from the last 7 days`,
            saving: null,
          }));
      }),
  },
  {
    id: 'one-zone',
    pillar: 'reliability',
    severity: 'medium',
    effort: 'high',
    risk: 'medium',
    confidence: 'low',
    needs: ['instances'],
    report: 'together',
    title: (h) => `Spread servers over more than one data centre in ${count(h.length, 'region')}`,
    why: 'All your servers in the region are in one availability zone, so one local fault can stop everything.',
    check: 'Regions with two or more running servers, all in the same availability zone.',
    steps: [
      'Pick the applications that must stay up, and accept the risk for the rest.',
      'Run those on at least two servers in different zones behind a load balancer, ideally with an auto scaling group.',
      'Keep their data in a service that spans zones, such as RDS Multi-AZ, EFS or S3.',
    ],
    find: (ctx) =>
      perRegion(ctx, (r, region) => {
        const up = r.instances.filter((i) => i.state === running.state);
        const zones = new Set(up.map((i) => i.zone));
        return up.length >= 2 && zones.size === 1
          ? [
              {
                id: region,
                name: region,
                note: `${String(up.length)} running servers, all in ${up[0]?.zone ?? 'one zone'}`,
                saving: null,
              },
            ]
          : [];
      }),
  },
];

/** Older server families and what replaces them. */
const NEWER: [RegExp, string][] = [
  [/^t[12]\./, 't3 or t4g'],
  [/^m[1-4]\./, 'm7i or m7g'],
  [/^(c1|cc2|c3|c4)\./, 'c7i or c7g'],
  [/^(cr1|r3|r4|m2)\./, 'r7i or r7g'],
  [/^(i2|i3)\./, 'i4i or i4g'],
  [/^(g2|g3s?|p2|p3)\./, 'g5 or newer'],
];
export const newerFamily = (type: string) => NEWER.find(([old]) => old.test(type))?.[1] ?? null;

export const performanceRules: Rule[] = [
  {
    id: 'ec2-busy',
    pillar: 'performance',
    severity: 'high',
    effort: 'medium',
    risk: 'low',
    confidence: 'high',
    needs: ['instances', 'usage'],
    report: 'each',
    title: () => 'Give an overloaded server more room',
    why: 'A server that is busy all day answers slowly and has nothing left for a peak.',
    check: `Running servers with an average CPU of 80% or more on at least 3 of the last ${String(METRIC_DAYS)} days.`,
    steps: [
      'Find out which program uses the processor; a fix there is cheaper than a larger server.',
      'Otherwise move to a larger size, or spread the work over more servers.',
    ],
    find: (ctx) =>
      perRegion(ctx, (r) =>
        r.instances.flatMap((i) => {
          const u = r.usage[i.id];
          if (i.state !== running.state || !u || u.busyDays < 3) return [];
          return [
            {
              id: i.id,
              name: i.name,
              title: `Give ${i.name ?? i.id} more room: its processor is overloaded`,
              note: `${i.type}, CPU at 80% or more on ${count(u.busyDays, 'day')} of ${String(u.days)}`,
              saving: null,
            },
          ];
        }),
      ),
  },
  {
    id: 'ec2-old-generation',
    pillar: 'performance',
    severity: 'medium',
    effort: 'medium',
    risk: 'medium',
    confidence: 'high',
    needs: ['instances'],
    report: 'together',
    title: (h) => `Move ${count(h.length, 'server')} to a newer generation`,
    why: 'Newer servers do more work for the same or a lower price.',
    check: 'Servers of previous generations, such as t2, m4, c4 and r4.',
    steps: [
      'Check that the operating system has the ENA and NVMe drivers newer servers need.',
      'Create a machine image as a backup, then stop the server, change its type and start it.',
    ],
    find: (ctx) =>
      perRegion(ctx, (r) =>
        r.instances.flatMap((i) => {
          const newer = newerFamily(i.type);
          return newer
            ? [{ id: i.id, name: i.name, note: `${i.type}; consider ${newer}`, saving: null }]
            : [];
        }),
      ),
  },
  {
    id: 'ebs-gp2',
    pillar: 'performance',
    severity: 'medium',
    effort: 'low',
    risk: 'low',
    confidence: 'high',
    needs: ['volumes'],
    report: 'together',
    title: (h) => `Move ${count(h.length, 'disk')} from gp2 to gp3`,
    why: 'gp3 disks cost about 20% less per GB, and small ones are faster.',
    check:
      'EBS volumes of type gp2. The saving is 20% of their cost; disks over 1 TB that need more than 3,000 IOPS save less.',
    steps: [
      'Change the type while the disk is in use; there is no downtime.',
      'For disks over 1 TB, set the IOPS to what the disk has today.',
    ],
    command: (h) =>
      commands(
        h,
        (v) =>
          `aws ec2 modify-volume --volume-id ${arg(v.id, 'volume-id')} --volume-type gp3 ${regionArg(v)}`,
      ),
    find: (ctx) =>
      perRegion(ctx, (r) =>
        r.volumes
          .filter((v) => v.type === 'gp2')
          .map((v) => {
            const cost = ctx.cost(v.id);
            return {
              id: v.id,
              name: v.name,
              note: `${String(v.sizeGb)} GB gp2`,
              saving: sumOrNull([cost ? cost.total * 0.2 : null]),
            };
          }),
      ),
  },
];

/**
 * Lambda runtimes AWS no longer supports, and when support for the others ends. From the AWS
 * documentation (Lambda runtimes), checked on 2026-12-31; unknown newer runtimes are not reported.
 */
const RETIRED = /^(nodejs|nodejs(4\.3|4\.3-edge|6\.10|8\.10|1[02468]\.x|20\.x)|python(2\.7|3\.[6-9]|3\.10)|java8|go1\.x|dotnetcore[\d.]+|dotnet[5-8](\.0)?|ruby(2\.[57]|3\.2)|provided|provided\.al2)$/; // prettier-ignore
const RETIRES: Record<string, string> = {
  'ruby3.3': '2027-03-31',
  'nodejs22.x': '2027-05-30',
  'python3.11': '2027-06-30',
  'java8.al2': '2027-06-30',
  java11: '2027-06-30',
  java17: '2027-06-30',
  'ruby3.4': '2028-03-31',
  'nodejs24.x': '2028-04-30',
  'python3.12': '2028-10-31',
  dotnet10: '2028-11-14',
};
/** "out of support", the date support ends when that is within 180 days, or null. */
export function runtimeProblem(runtime: string, now: Date): string | null {
  if (RETIRED.test(runtime)) return 'out of support';
  const ends = RETIRES[runtime];
  if (!ends || daysSince(ends, now) < -180) return null;
  return daysSince(ends, now) >= 0 ? 'out of support' : `support ends on ${ends}`;
}

const hasOwnTags = (tags: Record<string, string>) =>
  Object.keys(tags).some((k) => k !== 'Name' && !k.startsWith('aws:'));

export const operationsRules: Rule[] = [
  {
    id: 'lambda-runtime',
    pillar: 'operations',
    severity: 'medium',
    effort: 'medium',
    risk: 'medium',
    confidence: 'high',
    needs: ['functions'],
    report: 'together',
    title: (h) => `Update the language version of ${count(h.length, 'Lambda function')}`,
    why: 'Functions on a retired language version get no security fixes, and AWS later blocks changes to them.',
    check:
      'Lambda functions whose runtime AWS no longer supports, or stops supporting within 180 days.',
    steps: [
      'Test the function with the current version of its language.',
      'Change the runtime and deploy; keep the previous version so you can go back.',
    ],
    find: (ctx) =>
      perRegion(ctx, (r) =>
        r.functions.flatMap((f) => {
          const problem = f.runtime ? runtimeProblem(f.runtime, ctx.now) : null;
          return problem
            ? [{ id: f.arn, name: f.name, note: `${f.runtime ?? ''}: ${problem}`, saving: null }]
            : [];
        }),
      ),
  },
  {
    id: 'ec2-no-alarm',
    pillar: 'operations',
    severity: 'medium',
    effort: 'low',
    risk: 'low',
    confidence: 'medium',
    needs: ['instances', 'alarmedInstances'],
    report: 'together',
    title: (h) => `Add alarms to ${count(h.length, 'server')}`,
    why: 'Without an alarm, users notice a problem before you do.',
    check:
      'Running servers with no CloudWatch alarm of their own. Monitoring by other tools is not visible to this check.',
    steps: [
      'Create alarms for a failed status check and for high CPU, and send them to a team address.',
      'Add the CloudWatch agent to watch memory and disk space too; that also makes size advice more reliable.',
    ],
    find: (ctx) =>
      perRegion(ctx, (r) => {
        const alarmed = new Set(r.alarmedInstances);
        return r.instances
          .filter((i) => i.state === running.state && !alarmed.has(i.id))
          .map((i) => ({ id: i.id, name: i.name, note: `${i.type}, no alarm`, saving: null }));
      }),
  },
  {
    id: 'ec2-not-managed',
    pillar: 'operations',
    severity: 'low',
    effort: 'low',
    risk: 'low',
    confidence: 'high',
    needs: ['instances', 'managedInstances'],
    report: 'together',
    title: (h) => `Manage ${count(h.length, 'server')} with Systems Manager`,
    why: 'Systems Manager installs security updates on a schedule and gives remote access without an open SSH port.',
    check: 'Running servers that Systems Manager does not know.',
    steps: [
      'Give the server a role with the AmazonSSMManagedInstanceCore policy.',
      'Install the SSM agent if the system does not have it.',
      'Set up Patch Manager, and use Session Manager instead of SSH.',
    ],
    find: (ctx) =>
      perRegion(ctx, (r) => {
        const managed = new Set(r.managedInstances);
        return r.instances
          .filter((i) => i.state === running.state && !managed.has(i.id))
          .map((i) => ({ id: i.id, name: i.name, note: `${i.type}, not managed`, saving: null }));
      }),
  },
  {
    id: 'untagged',
    pillar: 'operations',
    severity: 'low',
    effort: 'low',
    risk: 'low',
    confidence: 'high',
    needs: ['instances', 'volumes', 'databases'],
    report: 'together',
    title: (h) => `Label ${count(h.length, 'resource')} with an owner and environment`,
    why: 'Without labels nobody knows whose resource it is, and costs cannot be split by team or project.',
    check: 'Servers, disks and databases with no tags other than a name.',
    steps: [
      'Agree on a few tags, for example owner, environment and project.',
      'Add them with Tag Editor, then switch them on as cost allocation tags in Billing.',
    ],
    find: (ctx) =>
      perRegion(ctx, (r) => [
        ...r.instances
          .filter((i) => !hasOwnTags(i.tags))
          .map((i) => ({ id: i.id, name: i.name, note: `Server, ${i.type}`, saving: null })),
        ...r.volumes
          .filter((v) => !hasOwnTags(v.tags))
          .map((v) => ({
            id: v.id,
            name: v.name,
            note: `Disk, ${String(v.sizeGb)} GB`,
            saving: null,
          })),
        ...r.databases
          .filter((d) => !hasOwnTags(d.tags))
          .map((d) => ({ id: d.id, name: d.id, note: `Database, ${d.type}`, saving: null })),
      ]),
  },
];

/** x86 server families with an ARM (Graviton) counterpart. */
const GRAVITON: [RegExp, string][] = [
  [/^t3a?\./, 't4g'],
  [/^m[56](a|i|d|n|ad|id|dn|in|idn)?\.|^m7[ai]\./, 'm7g'],
  [/^c[56](a|i|d|n|ad|id|dn|in|idn)?\.|^c7[ai]\./, 'c7g'],
  [/^r[56](a|i|d|n|b|ad|id|dn|in|idn)?\.|^r7[ai]z?\./, 'r7g'],
];
export const gravitonFamily = (type: string) =>
  GRAVITON.find(([x86]) => x86.test(type))?.[1] ?? null;

export const sustainabilityRules: Rule[] = [
  {
    id: 'ec2-graviton',
    pillar: 'sustainability',
    severity: 'low',
    effort: 'high',
    risk: 'medium',
    confidence: 'medium',
    needs: ['instances'],
    report: 'together',
    title: (h) => `Consider energy-saving Graviton processors for ${count(h.length, 'server')}`,
    why: 'AWS says Graviton servers use up to 60% less energy for the same work. They usually cost less too.',
    check: 'Running Linux servers of an Intel or AMD type that has a Graviton counterpart.',
    steps: [
      'Check that all software on the server has an ARM (arm64) version.',
      'Build a new server from an ARM machine image; an existing one cannot be converted.',
      'Test, then move the work over. Match it with the end of any reservation.',
    ],
    find: (ctx) =>
      perRegion(ctx, (r) =>
        r.instances.flatMap((i) => {
          const family = gravitonFamily(i.type);
          if (i.state !== running.state || i.arm || i.windows || !family) return [];
          return [
            { id: i.id, name: i.name, note: `${i.type}; the counterpart is ${family}`, saving: null }, // prettier-ignore
          ];
        }),
      ),
  },
  {
    id: 'lambda-arm',
    pillar: 'sustainability',
    severity: 'low',
    effort: 'low',
    risk: 'low',
    confidence: 'medium',
    needs: ['functions'],
    report: 'together',
    title: (h) => `Run ${count(h.length, 'Lambda function')} on ARM processors`,
    why: 'ARM functions use less energy and are 20% cheaper per second.',
    check: 'Lambda functions on x86 with a runtime that also runs on ARM.',
    steps: [
      'Python and Node.js functions without compiled packages usually work unchanged.',
      'Change the architecture to arm64, test, and publish.',
    ],
    find: (ctx) =>
      perRegion(ctx, (r) =>
        r.functions
          .filter((f) => !f.arm && f.runtime !== null && !RETIRED.test(f.runtime))
          .map((f) => ({ id: f.arn, name: f.name, note: `${f.runtime ?? ''}, x86`, saving: null })),
      ),
  },
];
