import { type Hit, type Rule } from '../engine.js';
import { arg, commands, count, daysSince, isActive, perRegion, regionArg } from '../helpers.js';
import { type OpenRule, type SecurityGroup } from '../inventory.js';

/** Ports for administration, file sharing and databases, which the internet should never reach. */
const SENSITIVE_PORTS: Record<number, string> = {
  21: 'FTP',
  22: 'SSH',
  23: 'Telnet',
  445: 'Windows file sharing',
  1433: 'SQL Server',
  1521: 'Oracle',
  2049: 'NFS',
  3306: 'MySQL',
  3389: 'Remote Desktop',
  5432: 'PostgreSQL',
  5601: 'Kibana',
  5985: 'Windows remote management',
  6379: 'Redis',
  9200: 'Elasticsearch',
  11211: 'Memcached',
  27017: 'MongoDB',
};
const KEY_MAX_DAYS = 90;

const allPorts = (r: OpenRule) =>
  r.protocol === '-1' || r.from === null || (r.from <= 1 && (r.to ?? 0) >= 65535);

/** What an open rule exposes: "every port", the names of sensitive ports, or null when harmless. */
export function exposure(
  group: Pick<SecurityGroup, 'open'>,
): { all: boolean; what: string } | null {
  const tcpOrUdp = group.open.filter((r) => ['-1', 'tcp', 'udp', '6', '17'].includes(r.protocol));
  if (tcpOrUdp.some(allPorts)) return { all: true, what: 'every port' };
  const ports = Object.entries(SENSITIVE_PORTS).filter(([port]) =>
    tcpOrUdp.some((r) => (r.from ?? 0) <= Number(port) && Number(port) <= (r.to ?? r.from ?? 0)),
  );
  if (ports.length === 0) return null;
  return { all: false, what: ports.map(([port, name]) => `${name} (${port})`).join(', ') };
}

const accountHit = (accountId: string, note: string): Hit => ({
  id: accountId,
  name: 'This account',
  region: null,
  note,
  saving: null,
});

export const securityRules: Rule[] = [
  {
    id: 'root-access-key',
    pillar: 'security',
    severity: 'critical',
    effort: 'low',
    risk: 'medium',
    confidence: 'high',
    needs: ['root'],
    report: 'together',
    title: () => 'Delete the access key of the root user',
    why: 'The root user can do everything, including closing the account, and cannot be limited. Anyone who gets this key owns the account.',
    check: 'The IAM account summary says the root user has an access key.',
    steps: [
      'Sign in as the root user and open Security credentials to see when the key was last used.',
      'If something still uses it, give that program an IAM role instead.',
      'Deactivate the key, wait a few days to be sure nothing breaks, then delete it.',
    ],
    find: (ctx) =>
      ctx.account.root.hasAccessKey
        ? [accountHit(ctx.accountId, 'The root user has an access key')]
        : [],
  },
  {
    id: 'root-mfa',
    pillar: 'security',
    severity: 'critical',
    effort: 'low',
    risk: 'low',
    confidence: 'high',
    needs: ['root'],
    report: 'together',
    title: () => 'Protect the root user with a second sign-in step',
    why: 'With only a password, one leaked or guessed password gives away the whole account.',
    check: 'The IAM account summary says the root user has no multi-factor authentication.',
    steps: [
      'Sign in as the root user and open Security credentials.',
      'Add a passkey, security key or authenticator app, and a second one as a spare.',
    ],
    find: (ctx) =>
      ctx.account.root.hasMfa
        ? []
        : [accountHit(ctx.accountId, 'The root user signs in with a password only')],
  },
  {
    id: 'user-mfa',
    pillar: 'security',
    severity: 'high',
    effort: 'low',
    risk: 'low',
    confidence: 'high',
    needs: ['users'],
    report: 'together',
    title: (h) =>
      `Turn on a second sign-in step for ${count(h.length, 'user')} with a console password`,
    why: 'Stolen passwords are the most common way into a cloud account. A second step stops them from being enough.',
    check: 'IAM users that have a console password and no multi-factor device.',
    steps: [
      'Ask each user to add a passkey or authenticator app under their own Security credentials.',
      'Remove the console password of users who do not need the console.',
      'Better in the long run: let people sign in through IAM Identity Center instead of IAM users.',
    ],
    find: (ctx) =>
      ctx.account.users
        .filter((u) => u.hasPassword && !u.hasMfa)
        .map((u) => ({
          id: u.arn,
          name: u.name,
          region: null,
          note: 'Has a console password, no second step',
          saving: null,
        })),
  },
  {
    id: 'access-key-old',
    pillar: 'security',
    severity: 'medium',
    effort: 'medium',
    risk: 'medium',
    confidence: 'high',
    needs: ['users'],
    report: 'together',
    title: (h) => `Replace or remove ${count(h.length, 'access key')} older than 90 days`,
    why: 'Access keys never expire. The older a key, the more places it has been copied to.',
    check: `Active IAM access keys created more than ${String(KEY_MAX_DAYS)} days ago.`,
    steps: [
      'Deactivate keys that have not been used for months, and delete them after a few weeks.',
      'Where a program running in AWS uses the key, give it an IAM role instead.',
      'For the rest, create a new key, switch the program over, then delete the old key.',
    ],
    find: (ctx) =>
      ctx.account.users.flatMap((u) =>
        u.keys
          .filter((k) => daysSince(k.createdAt, ctx.now) > KEY_MAX_DAYS)
          .map((k) => ({
            // The end of the key ID is enough to recognise it in the console.
            id: `${u.arn}#${k.id.slice(-4)}`,
            name: u.name,
            region: null,
            note: `Key ending in ${k.id.slice(-4)}: ${count(daysSince(k.createdAt, ctx.now), 'day')} old, ${
              k.lastUsedAt ? `last used on ${k.lastUsedAt.slice(0, 10)}` : 'never used'
            }`,
            saving: null,
          })),
      ),
  },
  {
    id: 'firewall-open',
    pillar: 'security',
    severity: 'high',
    effort: 'low',
    risk: 'medium',
    confidence: 'high',
    needs: ['securityGroups', 'securityGroupsInUse'],
    report: 'each',
    title: () => 'Close ports that are open to the whole internet',
    why: 'Automated attacks try every public address within minutes. Remote access and database ports should only be reachable from places you trust.',
    check:
      'Security groups in use that let any address (0.0.0.0/0 or ::/0) reach every port, or a remote access, file sharing or database port. Whether a server can really be reached also depends on its public address and network rules.',
    steps: [
      'Find out who needs the port, and from where.',
      'For remote access, use Session Manager, which needs no open port, or allow only your office or VPN address.',
      'For databases, allow only the security group of the application servers.',
      'Add the narrower rule first, test it, then remove the open one.',
    ],
    command: (h) =>
      commands(
        h,
        (g) =>
          `aws ec2 describe-security-group-rules --filters Name=group-id,Values=${arg(g.id, 'group-id')} ${regionArg(g)}`,
      ),
    find: (ctx) =>
      perRegion(ctx, (r) => {
        const used = new Set(r.securityGroupsInUse);
        return r.securityGroups.flatMap((g) => {
          const open = used.has(g.id) ? exposure(g) : null;
          if (!open) return [];
          return [
            {
              id: g.id,
              name: g.name,
              severity: open.all ? ('critical' as const) : ('high' as const),
              title: `Close ${open.what} to the internet in ${g.name}`,
              note: `Open to every address: ${open.what}`,
              saving: null,
            },
          ];
        });
      }),
  },
  {
    id: 'firewall-unused-open',
    pillar: 'security',
    severity: 'low',
    effort: 'low',
    risk: 'low',
    confidence: 'high',
    needs: ['securityGroups', 'securityGroupsInUse'],
    report: 'together',
    title: (h) => `Delete ${count(h.length, 'unused security group')} with open ports`,
    why: 'Nothing uses these groups today, but the next server that gets one is open to the internet at once.',
    check:
      'Security groups not attached to any network interface that allow any address to reach every port or a sensitive port. The default group cannot be deleted; remove its rules instead.',
    steps: [
      'Check that no launch template or infrastructure code refers to the group.',
      'Delete the group, or remove its open rules.',
    ],
    command: (h) =>
      commands(
        h.filter((g) => g.name !== 'default'),
        (g) => `aws ec2 delete-security-group --group-id ${arg(g.id, 'group-id')} ${regionArg(g)}`,
      ) || null,
    find: (ctx) =>
      perRegion(ctx, (r) => {
        const used = new Set(r.securityGroupsInUse);
        return r.securityGroups.flatMap((g) => {
          const open = used.has(g.id) ? null : exposure(g);
          return open
            ? [{ id: g.id, name: g.name, note: `Not in use, opens ${open.what}`, saving: null }]
            : [];
        });
      }),
  },
  {
    id: 's3-public',
    pillar: 'security',
    severity: 'high',
    effort: 'low',
    risk: 'medium',
    confidence: 'high',
    needs: ['buckets'],
    report: 'each',
    title: () => 'Make a public bucket private',
    why: 'Anyone on the internet can reach this bucket. Public buckets are a common cause of data leaks.',
    check:
      'Buckets whose policy or access list allows everyone, and where no public access block stops it.',
    steps: [
      'Check whether it is meant to be public, for example for a website.',
      'If a website uses it, serve the files through CloudFront and keep the bucket private.',
      'Otherwise turn on Block Public Access for the bucket.',
    ],
    command: (h) =>
      commands(
        h,
        (b) =>
          `aws s3api put-public-access-block --bucket ${arg(b.id, 'bucket')} --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true`,
      ),
    find: (ctx) =>
      ctx.account.buckets
        .filter((b) => b.public)
        .map((b) => ({
          id: b.name,
          name: b.name,
          region: b.region,
          title: `Check public access to bucket ${b.name}`,
          note: 'Everyone on the internet has access',
          saving: null,
        })),
  },
  {
    id: 'rds-public',
    pillar: 'security',
    severity: 'high',
    effort: 'medium',
    risk: 'medium',
    confidence: 'high',
    needs: ['databases'],
    report: 'each',
    title: () => 'Take a database off the internet',
    why: 'A database with a public address is one weak password or open firewall rule away from being read by others.',
    check: 'RDS databases with "publicly accessible" switched on.',
    steps: [
      'Make sure the application reaches the database from inside the same private network.',
      'Switch off public access in the database settings.',
    ],
    command: (h) =>
      commands(
        h,
        (d) =>
          `aws rds modify-db-instance --db-instance-identifier ${arg(d.id, 'database')} --no-publicly-accessible ${regionArg(d)}`,
      ),
    find: (ctx) =>
      perRegion(ctx, (r) =>
        r.databases
          .filter((d) => d.public)
          .map((d) => ({
            id: d.id,
            name: d.id,
            title: `Take database ${d.id} off the internet`,
            note: `${d.engine}, ${d.type}, publicly accessible`,
            saving: null,
          })),
      ),
  },
  {
    id: 'rds-unencrypted',
    pillar: 'security',
    severity: 'medium',
    effort: 'high',
    risk: 'medium',
    confidence: 'high',
    needs: ['databases'],
    report: 'together',
    title: (h) => `Encrypt ${count(h.length, 'database')}`,
    why: 'Encryption protects the data in the storage and in every backup, at no extra charge.',
    check: 'RDS databases without storage encryption.',
    steps: [
      'Encryption cannot be switched on later: take a snapshot and copy it with encryption on.',
      'Restore a new database from the encrypted copy and test it.',
      'Move the application over in a quiet period, then remove the old database.',
    ],
    find: (ctx) =>
      perRegion(ctx, (r) =>
        r.databases
          .filter((d) => !d.encrypted)
          .map((d) => ({
            id: d.id,
            name: d.id,
            note: `${d.engine}, ${d.type}, not encrypted`,
            saving: null,
          })),
      ),
  },
  {
    id: 'ebs-unencrypted',
    pillar: 'security',
    severity: 'medium',
    effort: 'medium',
    risk: 'medium',
    confidence: 'high',
    needs: ['volumes'],
    report: 'together',
    title: (h) => `Encrypt ${count(h.length, 'disk')}`,
    why: 'Encryption protects the data on the disk and in its snapshots, at no extra charge and with no noticeable slowdown.',
    check: 'EBS volumes without encryption.',
    steps: [
      'Take a snapshot of the disk and copy it with encryption on.',
      'Create a new disk from the encrypted copy.',
      'Stop the server, swap the disks and start it again.',
    ],
    find: (ctx) =>
      perRegion(ctx, (r) =>
        r.volumes
          .filter((v) => !v.encrypted)
          .map((v) => ({
            id: v.id,
            name: v.name,
            note: `${String(v.sizeGb)} GB ${v.type}, not encrypted`,
            saving: null,
          })),
      ),
  },
  {
    id: 'ebs-encryption-default',
    pillar: 'security',
    severity: 'low',
    effort: 'low',
    risk: 'low',
    confidence: 'high',
    needs: ['diskEncryptionDefault', 'instances', 'volumes', 'databases'],
    report: 'together',
    title: (h) => `Encrypt new disks automatically in ${count(h.length, 'region')}`,
    why: 'With this setting on, nobody can forget to encrypt a new disk.',
    check: 'Regions with servers, disks or databases where default EBS encryption is off.',
    steps: [
      'In each region, open EC2 settings, Data protection and security, and turn on default encryption.',
      'Existing disks do not change.',
    ],
    command: (h) => commands(h, (r) => `aws ec2 enable-ebs-encryption-by-default ${regionArg(r)}`),
    find: (ctx) =>
      perRegion(ctx, (r, region) =>
        isActive(r) && !r.diskEncryptionDefault
          ? [{ id: region, name: region, note: 'Default disk encryption is off', saving: null }]
          : [],
      ),
  },
  {
    id: 'imds-v1',
    pillar: 'security',
    severity: 'medium',
    effort: 'low',
    risk: 'medium',
    confidence: 'high',
    needs: ['instances'],
    report: 'together',
    title: (h) => `Require the safer metadata service on ${count(h.length, 'server')}`,
    why: "The old version of the metadata service lets a flaw in a web application leak the server's AWS credentials.",
    check: 'Servers that still accept version 1 of the instance metadata service (IMDSv1).',
    steps: [
      'Update old AWS tools and SDKs on the server.',
      'Check the CloudWatch metric MetadataNoToken: it should stay at 0 for a week.',
      'Then require version 2.',
    ],
    command: (h) =>
      commands(
        h,
        (i) =>
          `aws ec2 modify-instance-metadata-options --instance-id ${arg(i.id, 'instance-id')} --http-tokens required ${regionArg(i)}`,
      ),
    find: (ctx) =>
      perRegion(ctx, (r) =>
        r.instances
          .filter((i) => !i.tokenRequired)
          .map((i) => ({
            id: i.id,
            name: i.name,
            note: `${i.type}, ${i.state}, accepts IMDSv1`,
            saving: null,
          })),
      ),
  },
  {
    id: 'audit-trail-missing',
    pillar: 'security',
    severity: 'high',
    effort: 'low',
    risk: 'low',
    confidence: 'high',
    needs: ['auditTrail'],
    report: 'together',
    title: (h) => `Record account activity in ${count(h.length, 'region')}`,
    why: 'Without CloudTrail there is no lasting record of who changed what, which you need after a mistake or a break-in.',
    check: 'Regions that no active CloudTrail trail covers.',
    steps: [
      'Create one trail that covers all regions and stores its logs in a protected bucket.',
      'The first copy of management events is free; you pay only for storage.',
    ],
    find: (ctx) =>
      perRegion(ctx, (r, region) =>
        r.auditTrail ? [] : [{ id: region, name: region, note: 'No active trail', saving: null }],
      ),
  },
  {
    id: 'threat-detection-off',
    pillar: 'security',
    severity: 'medium',
    effort: 'low',
    risk: 'low',
    confidence: 'high',
    needs: ['threatDetection'],
    report: 'together',
    title: (h) => `Turn on threat detection in ${count(h.length, 'region')}`,
    why: 'GuardDuty warns you about stolen credentials, crypto-mining and other signs of a break-in. Attackers prefer regions you do not watch.',
    check: 'Regions where Amazon GuardDuty is not switched on.',
    steps: [
      'Start the 30-day free trial, which also shows what it will cost.',
      'Turn it on in every region, or block regions you do not use.',
      'Send its findings to e-mail or chat with EventBridge.',
    ],
    command: (h) => commands(h, (r) => `aws guardduty create-detector --enable ${regionArg(r)}`),
    find: (ctx) =>
      perRegion(ctx, (r, region) =>
        r.threatDetection
          ? []
          : [{ id: region, name: region, note: 'GuardDuty is off', saving: null }],
      ),
  },
];
