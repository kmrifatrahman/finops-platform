import { type Hit, type Rule } from '../engine.js';
import {
  arg,
  commands,
  count,
  daysSince,
  gigabytes,
  perRegion,
  regionArg,
  sumOrNull,
} from '../helpers.js';
import { type Instance, type InstanceUsage, METRIC_DAYS } from '../inventory.js';

const MB = 1024 ** 2;
/** Public IPv4 addresses cost $0.005 an hour each, in use or not (AWS list price, USD). */
const ADDRESS_USD_PER_MONTH = 3.65;

const label = (i: { id: string; name: string | null }) => i.name ?? i.id;
const usageNote = (u: InstanceUsage) =>
  `Average CPU ${u.averageCpu.toFixed(1)}%, highest ${u.maxCpu.toFixed(0)}%, over ${count(u.days, 'day')}`;
const COMMITTED_NOTE =
  'Covered by a reservation or savings plan, so the saving only starts when that ends or covers another server';

/** Enough history to judge, and running the whole time. */
const measured = (i: Instance, u: InstanceUsage | undefined): u is InstanceUsage =>
  i.state === 'running' && !i.spot && u !== undefined && u.days >= 7;

const isIdle = (u: InstanceUsage) => u.averageCpu <= 5 && u.maxDailyNetworkBytes <= 5 * MB;

const SMALLER: Record<string, string> = {
  micro: 'nano',
  small: 'micro',
  medium: 'small',
  large: 'medium',
  xlarge: 'large',
  '2xlarge': 'xlarge',
  '4xlarge': '2xlarge',
  '8xlarge': '4xlarge',
  '16xlarge': '8xlarge',
  '24xlarge': '12xlarge',
};

/** The next size down at half the price, or null when there is none. */
export function halfSize(type: string): string | null {
  const [family = '', size = ''] = type.split('.');
  const smaller = SMALLER[size];
  if (!smaller) return null;
  // Only the burstable (t) families go below large everywhere; t2/t3/t4g go down to nano.
  if (!/^t\d/.test(family) && ['nano', 'micro', 'small', 'medium'].includes(smaller)) return null;
  return `${family}.${smaller}`;
}

const NON_PRODUCTION = /(^|[^a-z])(dev|develop|development|test|testing|stage|staging|qa|uat|sandbox|demo)([^a-z]|$)/i; // prettier-ignore
const ENVIRONMENT_TAG = /^(env|environment|stage)$/i;

/** From the environment tag when there is one, else from the name. */
export function isNonProduction(i: Pick<Instance, 'name' | 'tags'>): boolean {
  const tag = Object.entries(i.tags).find(([key]) => ENVIRONMENT_TAG.test(key))?.[1];
  return NON_PRODUCTION.test(tag ?? i.name ?? '');
}

const committedNote = (committed: number | undefined) =>
  committed && committed > 0 ? `. ${COMMITTED_NOTE}` : '';

export const costRules: Rule[] = [
  {
    id: 'ebs-unattached',
    pillar: 'cost',
    severity: 'medium',
    effort: 'low',
    risk: 'low',
    confidence: 'high',
    needs: ['volumes'],
    report: 'together',
    title: (h) => `Delete ${count(h.length, 'disk')} not attached to any server`,
    why: 'A disk is billed for its full size even when no server uses it.',
    check: 'EBS volumes in the "available" state for at least 7 days since they were created.',
    steps: [
      'Check with the owner that nobody plans to attach the disk again.',
      'Take a snapshot if the data may be needed; a snapshot costs less than a disk.',
      'Delete the disk.',
    ],
    command: (h) =>
      commands(
        h,
        (v) => `aws ec2 delete-volume --volume-id ${arg(v.id, 'volume-id')} ${regionArg(v)}`,
      ),
    find: (ctx) =>
      perRegion(ctx, (r) =>
        r.volumes
          .filter((v) => !v.attached && daysSince(v.createdAt, ctx.now) >= 7)
          .map((v) => ({
            id: v.id,
            name: v.name,
            note: `${String(v.sizeGb)} GB ${v.type}, not attached`,
            saving: ctx.cost(v.id)?.total ?? null,
          })),
      ),
  },
  {
    id: 'ec2-stopped',
    pillar: 'cost',
    severity: 'low',
    effort: 'low',
    risk: 'medium',
    confidence: 'high',
    needs: ['instances', 'volumes'],
    report: 'each',
    title: () => 'Remove a server that has been stopped for over 30 days',
    why: 'A stopped server costs nothing itself, but its disks are still billed in full.',
    check: 'EC2 instances stopped for more than 30 days. The saving is the cost of their disks.',
    steps: [
      'Check with the owner that the server is no longer needed.',
      'Create a machine image as a backup, so the server can be brought back.',
      'Terminate the server, and delete disks that are not removed with it.',
    ],
    command: (h) =>
      commands(
        h,
        (i) =>
          `aws ec2 create-image --instance-id ${arg(i.id, 'instance-id')} --name backup-${arg(i.id, 'instance-id')} ${regionArg(i)}`,
      ),
    find: (ctx) =>
      perRegion(ctx, (r) =>
        r.instances
          .filter((i) => i.state === 'stopped' && daysSince(i.stoppedAt, ctx.now) > 30)
          .map((i) => ({
            id: i.id,
            name: i.name,
            title: `Remove ${label(i)}, stopped for ${count(daysSince(i.stoppedAt, ctx.now), 'day')}`,
            note: `${i.type}, ${count(i.volumeIds.length, 'disk')} still billed`,
            saving: sumOrNull(i.volumeIds.map((v) => ctx.cost(v)?.total ?? null)),
          })),
      ),
  },
  {
    id: 'snapshot-orphaned',
    pillar: 'cost',
    severity: 'medium',
    effort: 'low',
    risk: 'medium',
    confidence: 'medium',
    needs: ['snapshots', 'volumes', 'images'],
    report: 'together',
    title: (h) => `Review ${count(h.length, 'snapshot')} whose disk no longer exists`,
    why: 'Old snapshots of deleted disks are easy to forget and are billed every month.',
    check:
      'Snapshots over 30 days old whose source disk is gone and that no machine image uses. Snapshots share data, so the real saving can be lower.',
    steps: [
      'Check whether any snapshot must be kept, for example for legal or audit reasons.',
      'Move the ones you must keep for over 90 days to the cheaper archive tier.',
      'Delete the rest, and set up a Data Lifecycle Manager policy so old snapshots expire.',
    ],
    command: (h) =>
      commands(
        h,
        (s) => `aws ec2 delete-snapshot --snapshot-id ${arg(s.id, 'snapshot-id')} ${regionArg(s)}`,
      ),
    find: (ctx) =>
      perRegion(ctx, (r) => {
        const volumes = new Set(r.volumes.map((v) => v.id));
        const inImages = new Set(r.images.flatMap((i) => i.snapshotIds));
        return r.snapshots
          .filter(
            (s) =>
              daysSince(s.startedAt, ctx.now) > 30 &&
              !(s.volumeId && volumes.has(s.volumeId)) &&
              !inImages.has(s.id),
          )
          .map((s) => ({
            id: s.id,
            name: s.name,
            note: `${count(daysSince(s.startedAt, ctx.now), 'day')} old, from a ${String(s.sizeGb)} GB disk`,
            saving: ctx.cost(s.id)?.total ?? null,
          }));
      }),
  },
  {
    id: 'image-unused',
    pillar: 'cost',
    severity: 'medium',
    effort: 'medium',
    risk: 'medium',
    confidence: 'medium',
    needs: ['images', 'instances', 'launchTemplateImages', 'snapshots'],
    report: 'together',
    title: (h) => `Clean up ${count(h.length, 'old machine image')} no server uses`,
    why: 'Every machine image keeps its snapshots, which are billed until the image is removed. Daily backup images add up quickly when nothing deletes the old ones.',
    check:
      'Your own images over 90 days old, not used by a server or launch template and not launched in the last 90 days. Snapshots share data, so the real saving can be lower.',
    steps: [
      'Decide how long backups must be kept, for example daily for 30 days and monthly for a year.',
      'If a backup tool makes these images, set its retention first, or they will come back.',
      'Check that no auto scaling group, script or other account uses the image.',
      'Deregister the image, then delete its snapshots.',
    ],
    command: (h) =>
      commands(
        h,
        (i) => `aws ec2 deregister-image --image-id ${arg(i.id, 'image-id')} ${regionArg(i)}`,
      ),
    find: (ctx) =>
      perRegion(ctx, (r) => {
        const used = new Set([...r.instances.map((i) => i.imageId), ...r.launchTemplateImages]);
        // A snapshot shared with an image that stays cannot be deleted, so it saves nothing.
        const old = r.images.filter(
          (i) =>
            daysSince(i.createdAt, ctx.now) > 90 &&
            (i.lastLaunchedAt === null || daysSince(i.lastLaunchedAt, ctx.now) > 90) &&
            !used.has(i.id),
        );
        const oldIds = new Set(old.map((i) => i.id));
        const kept = new Set(
          r.images.filter((i) => !oldIds.has(i.id)).flatMap((i) => i.snapshotIds),
        );
        const counted = new Set<string>();
        return old.map((i) => {
          const own = i.snapshotIds.filter((s) => !kept.has(s) && !counted.has(s));
          own.forEach((s) => counted.add(s));
          return {
            id: i.id,
            name: i.name,
            note: `${count(daysSince(i.createdAt, ctx.now), 'day')} old, ${count(i.snapshotIds.length, 'snapshot')}`,
            saving: sumOrNull(own.map((s) => ctx.cost(s)?.total ?? null)),
          };
        });
      }),
  },
  {
    id: 'address-idle',
    pillar: 'cost',
    severity: 'low',
    effort: 'low',
    risk: 'low',
    confidence: 'high',
    needs: ['addresses'],
    report: 'together',
    title: (h) => `Release ${count(h.length, 'unused public IP address', 'unused public IP addresses')}`, // prettier-ignore
    why: 'AWS charges for every public IP address you hold, also when nothing uses it.',
    check: 'Elastic IP addresses that are not associated with a server or network interface.',
    steps: [
      'Check that no DNS record, partner or firewall list still refers to the address: once released, you cannot count on getting it back.',
      'Release the address.',
    ],
    command: (h) =>
      commands(
        h,
        (a) =>
          `aws ec2 release-address --allocation-id ${arg(a.id, 'allocation-id')} ${regionArg(a)}`,
      ),
    find: (ctx) =>
      perRegion(ctx, (r) =>
        r.addresses
          .filter((a) => !a.associated)
          .map((a) => ({
            id: a.id,
            name: a.ip,
            note: 'Not associated with anything',
            saving:
              ctx.cost(a.id)?.total ??
              (ctx.costs?.currency === 'USD' ? ADDRESS_USD_PER_MONTH : null),
          })),
      ),
  },
  {
    id: 'load-balancer-empty',
    pillar: 'cost',
    severity: 'medium',
    effort: 'low',
    risk: 'medium',
    confidence: 'high',
    needs: ['loadBalancers'],
    report: 'each',
    title: () => 'Delete a load balancer with nothing behind it',
    why: 'A load balancer is billed by the hour even when it has no servers to send traffic to.',
    check: 'Load balancers over 7 days old whose target groups hold no targets.',
    steps: [
      'Check that it is not used only to redirect traffic or return a fixed answer.',
      'Remove DNS records that point to it.',
      'Delete the load balancer.',
    ],
    command: (h) =>
      commands(
        h,
        (l) =>
          `aws elbv2 delete-load-balancer --load-balancer-arn ${arg(l.id, 'load-balancer-arn')} ${regionArg(l)}`,
      ),
    find: (ctx) =>
      perRegion(ctx, (r) =>
        r.loadBalancers
          .filter((l) => l.targets === 0 && daysSince(l.createdAt, ctx.now) >= 7)
          .map((l) => ({
            id: l.arn,
            name: l.name,
            title: `Delete load balancer ${l.name}, which has nothing behind it`,
            note: 'No targets registered',
            saving: ctx.cost(l.arn)?.total ?? null,
          })),
      ),
  },
  {
    id: 'nat-gateway-idle',
    pillar: 'cost',
    severity: 'medium',
    effort: 'low',
    risk: 'medium',
    confidence: 'high',
    needs: ['natGateways'],
    report: 'each',
    title: () => 'Delete a NAT gateway nothing uses',
    why: 'A NAT gateway costs over $30 a month before it carries any traffic.',
    check: `NAT gateways over ${String(METRIC_DAYS)} days old that sent no data in the last ${String(METRIC_DAYS)} days.`,
    steps: [
      'Check the route tables that point to it.',
      'Remove those routes, then delete the gateway and release its public IP address.',
    ],
    command: (h) =>
      commands(
        h,
        (n) =>
          `aws ec2 delete-nat-gateway --nat-gateway-id ${arg(n.id, 'nat-gateway-id')} ${regionArg(n)}`,
      ),
    find: (ctx) =>
      perRegion(ctx, (r) =>
        r.natGateways
          .filter((n) => n.bytesOut === 0 && daysSince(n.createdAt, ctx.now) > METRIC_DAYS)
          .map((n) => ({
            id: n.id,
            name: n.name,
            title: `Delete NAT gateway ${label(n)}, which nothing uses`,
            note: `No traffic in ${String(METRIC_DAYS)} days`,
            saving: ctx.cost(n.id)?.total ?? null,
          })),
      ),
  },
  {
    id: 'ec2-idle',
    pillar: 'cost',
    severity: 'high',
    effort: 'low',
    risk: 'medium',
    confidence: 'high',
    needs: ['instances', 'usage'],
    report: 'each',
    title: () => 'Stop a server that is doing nothing',
    why: 'This server hardly uses its processor or network, so it probably does no useful work.',
    check: `Running servers whose average CPU was 5% or less and whose network traffic stayed under 5 MB a day, over the last ${String(METRIC_DAYS)} days (at least 7 days of figures).`,
    steps: [
      'Ask the owner what the server is for.',
      'Stop it for a week. Nothing is lost, and it can be started again.',
      'If nobody misses it, create a machine image as a backup and terminate it.',
    ],
    command: (h) =>
      commands(
        h,
        (i) => `aws ec2 stop-instances --instance-ids ${arg(i.id, 'instance-id')} ${regionArg(i)}`,
      ),
    find: (ctx) =>
      perRegion(ctx, (r) =>
        r.instances.flatMap((i) => {
          const u = r.usage[i.id];
          if (!measured(i, u) || !isIdle(u)) return [];
          const cost = ctx.cost(i.id);
          return [
            {
              id: i.id,
              name: i.name,
              title: `Stop ${label(i)}, a server doing almost nothing`,
              note: `${i.type}. ${usageNote(u)}${committedNote(cost?.computeCommitted)}`,
              saving: cost ? cost.computeOnDemand : null,
            },
          ];
        }),
      ),
  },
  {
    id: 'ec2-oversized',
    pillar: 'cost',
    severity: 'medium',
    effort: 'medium',
    risk: 'medium',
    confidence: 'low',
    needs: ['instances', 'usage'],
    report: 'each',
    title: () => 'Move a server to a smaller size',
    why: 'The processor is far larger than this server needs. One size smaller costs half as much.',
    check: `Running servers that are not idle, with average CPU of 10% or less and never above 40%, over the last ${String(METRIC_DAYS)} days. AWS does not report memory use by default, so memory must be checked first.`,
    steps: [
      'Check memory use on the server: the smaller size has half the memory.',
      'If a reservation covers the server, plan the change for when the reservation ends.',
      'Create a machine image as a backup.',
      'Stop the server, change its type and start it again. Expect a few minutes of downtime.',
      'Watch CPU and memory for a week; moving back takes the same steps.',
    ],
    command: (h) =>
      commands(
        h,
        (i) =>
          `aws ec2 modify-instance-attribute --instance-id ${arg(i.id, 'instance-id')} --instance-type <smaller-type> ${regionArg(i)}`,
      ),
    find: (ctx) =>
      perRegion(ctx, (r) =>
        r.instances.flatMap((i) => {
          const u = r.usage[i.id];
          const smaller = halfSize(i.type);
          if (!measured(i, u) || isIdle(u) || !smaller) return [];
          if (u.averageCpu > 10 || u.maxCpu > 40) return [];
          const cost = ctx.cost(i.id);
          return [
            {
              id: i.id,
              name: i.name,
              title: `Move ${label(i)} from ${i.type} to ${smaller}`,
              note: `${usageNote(u)}${committedNote(cost?.computeCommitted)}`,
              saving: cost ? cost.computeOnDemand * 0.5 : null,
            },
          ];
        }),
      ),
  },
  {
    id: 'ec2-schedule',
    pillar: 'cost',
    severity: 'medium',
    effort: 'medium',
    risk: 'low',
    confidence: 'medium',
    needs: ['instances', 'usage'],
    report: 'each',
    title: () => 'Switch a test server off outside working hours',
    why: 'A test or development server is rarely needed at night and at weekends. Running it 12 hours on weekdays uses 36% of the week.',
    check: `Servers whose environment tag or name says development, test, staging, QA or demo, that ran for the last ${String(METRIC_DAYS)} days without a break. The saving is 64% of the on-demand price.`,
    steps: [
      'Agree working hours with the team that uses the server.',
      'Create start and stop schedules with Amazon EventBridge Scheduler or the AWS Instance Scheduler.',
      'Tell the team how to start the server by hand when they need it.',
    ],
    find: (ctx) =>
      perRegion(ctx, (r) =>
        r.instances.flatMap((i) => {
          const u = r.usage[i.id];
          if (!measured(i, u) || isIdle(u) || !isNonProduction(i)) return [];
          if (daysSince(i.launchedAt, ctx.now) < METRIC_DAYS) return [];
          const cost = ctx.cost(i.id);
          return [
            {
              id: i.id,
              name: i.name,
              title: `Switch ${label(i)} off outside working hours`,
              note: `${i.type}, running since ${(i.launchedAt ?? '').slice(0, 10)}${committedNote(cost?.computeCommitted)}`,
              saving: cost ? cost.computeOnDemand * 0.64 : null,
            },
          ];
        }),
      ),
  },
  {
    id: 'commitment-unused',
    pillar: 'cost',
    severity: 'high',
    effort: 'low',
    risk: 'low',
    confidence: 'high',
    needs: ['databases', 'instances'],
    report: 'each',
    title: () => 'You are paying for a reservation that is not fully used',
    why: 'A reservation is billed for every hour, whether something uses it or not.',
    check:
      'Reservations and savings plans with unused hours worth at least 1 in your latest monthly bill.',
    steps: [
      'Check whether something you run on demand could use the reservation, for example after a change of size or region.',
      'If a server or database was removed on purpose, do not renew the reservation; note its end date.',
      'Standard EC2 reservations can be sold on the Reserved Instance Marketplace. Database reservations cannot be sold or cancelled.',
    ],
    find: (ctx) =>
      (ctx.costs?.unusedCommitments ?? [])
        .filter((c) => c.cost >= 1)
        .map((c) => ({
          id: c.id,
          name: c.description,
          region: c.region,
          title: `Unused reservation: ${c.service}`,
          note: `${c.cost.toFixed(2)} ${ctx.costs?.currency ?? ''} paid for hours nothing used, in ${c.period.slice(0, 7)}`,
          // Not counted as a saving: most reservations cannot be cancelled before they end.
          saving: null,
        })),
  },
  {
    id: 'reservation-ending',
    pillar: 'cost',
    severity: 'medium',
    effort: 'low',
    risk: 'low',
    confidence: 'high',
    needs: ['reservations'],
    report: 'together',
    title: (h) => `Decide on ${count(h.length, 'server reservation')} ending within 60 days`,
    why: 'When a reservation ends, the same servers go back to the full on-demand price. It is also the best moment to change their size.',
    check: 'Active EC2 Reserved Instances that end within 60 days.',
    steps: [
      'Decide first whether each server should be smaller, newer or switched off.',
      'Then buy a savings plan or a new reservation for what will keep running.',
    ],
    find: (ctx) =>
      perRegion(ctx, (r) =>
        r.reservations
          .filter((x) => daysSince(x.endsAt, ctx.now) >= -60)
          .map((x) => ({
            id: x.id,
            name: `${String(x.count)} × ${x.type}`,
            note: `Ends on ${x.endsAt.slice(0, 10)}`,
            saving: null,
          })),
      ),
  },
  {
    id: 'logs-forever',
    pillar: 'cost',
    severity: 'low',
    effort: 'low',
    risk: 'low',
    confidence: 'high',
    needs: ['logGroups'],
    report: 'together',
    title: (h) => `Set an end date for logs in ${count(h.length, 'log group')}`,
    why: 'Logs without a retention setting are kept, and billed, for ever.',
    check: 'CloudWatch log groups that hold data and have no retention setting.',
    steps: [
      'Decide how long logs are needed; 30 to 90 days suits most applications, audit logs need longer.',
      'Set the retention on each group. Older logs are then deleted automatically.',
    ],
    command: (h) =>
      commands(
        h,
        (g) =>
          `aws logs put-retention-policy --log-group-name ${arg(g.name, 'log-group')} --retention-in-days 90 ${regionArg(g)}`,
      ),
    find: (ctx) =>
      perRegion(ctx, (r, region) =>
        r.logGroups
          .filter((g) => g.retentionDays === null && g.storedBytes > 0)
          .map((g) => ({
            id: `${region}:${g.name}`,
            name: g.name,
            note: `${gigabytes(g.storedBytes)} stored, never deleted`,
            saving: null,
          })),
      ),
  },
  {
    id: 's3-no-lifecycle',
    pillar: 'cost',
    severity: 'low',
    effort: 'low',
    risk: 'low',
    confidence: 'medium',
    needs: ['buckets'],
    report: 'together',
    title: (h) => `Add storage rules to ${count(h.length, 'bucket')}`,
    why: 'Files that are rarely opened cost much less in a cheaper storage class, and S3 can move them for you.',
    check: 'S3 buckets with at least 1 GB in the Standard class and no lifecycle rules.',
    steps: [
      'Turn on S3 Intelligent-Tiering, or add a lifecycle rule that moves files older than 30 or 90 days to a cheaper class.',
      'Add a rule that removes unfinished uploads after 7 days.',
      'Files under 128 KB gain nothing from moving; leave those in Standard.',
    ],
    find: (ctx) =>
      ctx.account.buckets
        .filter((b) => !b.hasLifecycle && (b.standardBytes ?? 0) >= 1024 ** 3)
        .map((b) => ({
          id: b.name,
          name: b.name,
          region: b.region,
          note: `${gigabytes(b.standardBytes ?? 0)} in Standard, no lifecycle rules`,
          saving: null,
        })),
  },
  {
    id: 'budget-missing',
    pillar: 'cost',
    severity: 'medium',
    effort: 'low',
    risk: 'low',
    confidence: 'high',
    needs: ['budgets'],
    report: 'together',
    title: () => 'Create a budget with an alert',
    why: 'Without a budget alert, an unexpected cost is only noticed when the bill arrives.',
    check: 'The account has no AWS Budgets.',
    steps: [
      'In Billing and Cost Management, open Budgets and create a monthly cost budget.',
      'Add alerts at 80% of actual spend and 100% of forecast spend. The first budgets are free.',
    ],
    find: (ctx) =>
      ctx.account.budgets > 0
        ? []
        : [
            {
              id: ctx.accountId,
              name: 'This account',
              region: null,
              note: 'No budgets found',
              saving: null,
            },
          ],
  },
  {
    id: 'aws-suggestion',
    pillar: 'cost',
    severity: 'medium',
    effort: 'low',
    risk: 'low',
    confidence: 'high',
    needs: ['awsSuggestions'],
    report: 'each',
    title: () => 'Saving suggested by AWS',
    why: "AWS's own Cost Optimization Hub suggests this change, based on how the resource was used.",
    check: 'Taken as it is from the AWS Cost Optimization Hub of this account.',
    steps: [
      'Open Cost Optimization Hub in the AWS console to see the figures behind the suggestion.',
      'Apply the change in a quiet period and watch the resource for a few days.',
    ],
    find: (ctx) =>
      ctx.account.awsSuggestions.map((s): Hit => ({
        id: s.resourceId,
        name: null,
        region: s.region,
        title: `${ACTIONS[s.action] ?? 'Change'} ${RESOURCE_NAMES[s.resourceType] ?? s.resourceType} ${ctx.identify(s.resourceId, s.region)?.name ?? s.resourceId}`,
        note: `Now: ${s.current}. Suggested: ${s.recommended}`,
        saving: s.monthlySaving,
        currency: s.currency,
      })),
  },
];

const ACTIONS: Record<string, string> = {
  Rightsize: 'Resize',
  Stop: 'Stop',
  Delete: 'Delete',
  Upgrade: 'Upgrade',
  MigrateToGraviton: 'Move to Graviton:',
  PurchaseSavingsPlans: 'Buy a savings plan:',
  PurchaseReservedInstances: 'Buy a reservation:',
  ScaleIn: 'Scale in',
};
const RESOURCE_NAMES: Record<string, string> = {
  EbsVolume: 'disk',
  Ec2Instance: 'server',
  LambdaFunction: 'function',
  RdsDbInstance: 'database',
};
