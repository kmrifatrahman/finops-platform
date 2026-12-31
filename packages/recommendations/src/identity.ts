import { type AwsInventory } from './inventory.js';

/** What a resource is, so people recognise it without looking up its ID in AWS. */
export interface Identity {
  /** Plain-language kind, e.g. "Server (EC2)". */
  type: string;
  name: string | null;
  arn: string | null;
  /** What it belongs to, e.g. "Attached to web-1"; often the only clue for unnamed disks. */
  context: string | null;
}

export type Identify = (id: string, region: string | null) => Identity | null;

/** Not part of a longer ID such as ami-…; an underscore may stand on either side. */
const SERVER_ID = /(?<![0-9a-z])i-[0-9a-f]{8,17}(?![0-9a-z])/;
const REGION = /^[a-z]{2}(-[a-z]+)+-\d$/;

/** Kinds that appear on the bill only, recognised by their ARN. */
function fromArn(arn: string): string {
  if (arn.includes(':reserved-instances/')) return 'Server reservation';
  if (/^arn:[^:]+:rds:.*:ri:/.test(arn)) return 'Database reservation';
  if (arn.includes(':savingsplan')) return 'Savings plan';
  return 'AWS resource';
}

/** Looks up every resource of one inventory by ID (and region, as some names repeat per region). */
export function identities(inventory: AwsInventory): Identify {
  const { accountId } = inventory;
  const known = new Map<string, Identity>();
  const add = (
    region: string | null,
    id: string,
    type: string,
    arn: string,
    name: string | null = null,
    context: string | null = null,
  ) => known.set(`${region ?? ''}|${id}`, { type, name, arn, context });

  for (const [region, r] of Object.entries(inventory.regions)) {
    const ec2 = (kind: string, id: string) => `arn:aws:ec2:${region}:${accountId}:${kind}/${id}`;
    const servers = new Map(r.instances.map((i) => [i.id, i.name ?? i.id]));
    const serverOfDisk = new Map(
      r.instances.flatMap((i) => i.volumeIds.map((v) => [v, i.name ?? i.id] as const)),
    );
    const disks = new Map(r.volumes.map((v) => [v.id, v.name]));
    /** Backup tools write the server's ID into the name or description. */
    const backupOf = (...texts: (string | null)[]) => {
      const id = texts.map((t) => SERVER_ID.exec(t ?? '')?.[0]).find((m) => m !== undefined);
      return id ? `Made from server ${servers.get(id) ?? id}` : null;
    };

    for (const i of r.instances) add(region, i.id, 'Server (EC2)', ec2('instance', i.id), i.name);
    for (const v of r.volumes) {
      const server = serverOfDisk.get(v.id);
      const context = server ? `Attached to ${server}` : v.attached ? null : 'Not attached';
      add(region, v.id, 'Disk (EBS)', ec2('volume', v.id), v.name, context);
    }
    for (const s of r.snapshots) {
      const disk = s.volumeId ? (serverOfDisk.get(s.volumeId) ?? disks.get(s.volumeId)) : null;
      const context =
        backupOf(s.name, s.description) ??
        (disk ? `Made from a disk of ${disk}` : s.description?.trim() || null);
      add(region, s.id, 'Disk snapshot', `arn:aws:ec2:${region}::snapshot/${s.id}`, s.name, context); // prettier-ignore
    }
    for (const i of r.images)
      add(region, i.id, 'Machine image (AMI)', `arn:aws:ec2:${region}::image/${i.id}`, i.name, backupOf(i.name)); // prettier-ignore
    for (const a of r.addresses)
      add(region, a.id, 'Public IP address', ec2('elastic-ip', a.id), a.ip || null);
    for (const n of r.natGateways)
      add(region, n.id, 'NAT gateway', ec2('natgateway', n.id), n.name);
    for (const g of r.securityGroups)
      add(region, g.id, 'Security group', ec2('security-group', g.id), g.name);
    for (const x of r.reservations)
      add(region, x.id, 'Server reservation', ec2('reserved-instances', x.id));
    for (const l of r.loadBalancers) add(region, l.arn, 'Load balancer', l.arn, l.name);
    for (const d of r.databases) {
      const type = d.cluster ? 'Database cluster (RDS)' : 'Database (RDS)';
      add(region, d.id, type, d.arn, d.id, `${d.engine}, ${d.type}`);
    }
    for (const f of r.functions) add(region, f.arn, 'Lambda function', f.arn, f.name);
    for (const g of r.logGroups)
      add(region, `${region}:${g.name}`, 'Log group', `arn:aws:logs:${region}:${accountId}:log-group:${g.name}`, g.name); // prettier-ignore
  }
  for (const u of inventory.account.users) {
    add(null, u.arn, 'IAM user', u.arn, u.name);
    for (const k of u.keys)
      add(null, `${u.arn}#${k.id.slice(-4)}`, 'Access key', u.arn, u.name, `Key ending in ${k.id.slice(-4)}`); // prettier-ignore
  }
  for (const b of inventory.account.buckets)
    add(b.region, b.name, 'S3 bucket', `arn:aws:s3:::${b.name}`, b.name);

  return (id, region) => {
    const found = known.get(`${region ?? ''}|${id}`);
    if (found) return found;
    if (id === accountId) return { type: 'AWS account', name: null, arn: null, context: null };
    if (REGION.test(id)) return { type: 'Region', name: id, arn: null, context: null };
    // AWS's own suggestions sometimes give the full ARN of something listed under its short ID.
    if (id.startsWith('arn:')) {
      const short = known.get(`${region ?? ''}|${id.split(/[/:]/).at(-1) ?? ''}`);
      return short ?? { type: fromArn(id), name: null, arn: id, context: null };
    }
    return null;
  };
}
