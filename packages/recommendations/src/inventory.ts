/**
 * What a scan reads from one AWS account: settings and usage figures only, never the contents of
 * files, databases or logs. The scanner (@finops/connectors) fills it; the rules only read it, so
 * the same inventory always gives the same recommendations.
 */
export interface Instance {
  id: string;
  name: string | null;
  type: string;
  arm: boolean;
  windows: boolean;
  spot: boolean;
  state: string;
  /** When it last changed to stopped, if AWS says so. */
  stoppedAt: string | null;
  launchedAt: string | null;
  zone: string | null;
  imageId: string | null;
  tokenRequired: boolean;
  volumeIds: string[];
  tags: Record<string, string>;
}

/** CloudWatch figures over the last METRIC_DAYS days. */
export interface InstanceUsage {
  days: number;
  averageCpu: number;
  /** Highest single reading. */
  maxCpu: number;
  /** Days whose average CPU was 80% or more. */
  busyDays: number;
  /** Highest network traffic (in + out) on one day. */
  maxDailyNetworkBytes: number;
}

export interface Volume {
  id: string;
  name: string | null;
  type: string;
  sizeGb: number;
  encrypted: boolean;
  attached: boolean;
  createdAt: string | null;
  tags: Record<string, string>;
}
export interface Snapshot {
  id: string;
  name: string | null;
  /** Often names the server it was made from. */
  description: string | null;
  volumeId: string | null;
  startedAt: string;
  sizeGb: number;
}
export interface Image {
  id: string;
  name: string | null;
  createdAt: string;
  lastLaunchedAt: string | null;
  snapshotIds: string[];
}
export interface Address {
  id: string;
  ip: string;
  associated: boolean;
}
export interface NatGateway {
  id: string;
  name: string | null;
  createdAt: string | null;
  /** Bytes sent to the internet over METRIC_DAYS days; null when CloudWatch has no figures. */
  bytesOut: number | null;
}
export interface LoadBalancer {
  arn: string;
  name: string;
  createdAt: string | null;
  targets: number;
}
export interface OpenRule {
  protocol: string;
  /** Null for all ports. */
  from: number | null;
  to: number | null;
}
export interface SecurityGroup {
  id: string;
  name: string;
  /** Inbound rules that allow the whole internet (0.0.0.0/0 or ::/0). */
  open: OpenRule[];
}
export interface Database {
  id: string;
  arn: string;
  engine: string;
  type: string;
  multiZone: boolean;
  cluster: boolean;
  public: boolean;
  encrypted: boolean;
  backupDays: number;
  tags: Record<string, string>;
}
export interface LambdaFunction {
  name: string;
  arn: string;
  runtime: string | null;
  arm: boolean;
}
export interface LogGroup {
  name: string;
  retentionDays: number | null;
  storedBytes: number;
}
export interface Reservation {
  id: string;
  type: string;
  count: number;
  endsAt: string;
}

/** Everything read per region. The keys are the scan's "areas". */
export interface RegionInventory {
  instances: Instance[];
  usage: Record<string, InstanceUsage>;
  volumes: Volume[];
  snapshots: Snapshot[];
  images: Image[];
  /** Image IDs used by the default or latest version of a launch template. */
  launchTemplateImages: string[];
  addresses: Address[];
  natGateways: NatGateway[];
  loadBalancers: LoadBalancer[];
  securityGroups: SecurityGroup[];
  /** Security groups attached to at least one network interface. */
  securityGroupsInUse: string[];
  databases: Database[];
  functions: LambdaFunction[];
  logGroups: LogGroup[];
  /** Whether a CloudTrail trail that is switched on records this region. */
  auditTrail: boolean;
  threatDetection: boolean;
  diskEncryptionDefault: boolean;
  /** Instance IDs that have at least one CloudWatch alarm. */
  alarmedInstances: string[];
  /** Instance IDs managed by Systems Manager. */
  managedInstances: string[];
  reservations: Reservation[];
}

export interface IamUser {
  name: string;
  arn: string;
  hasPassword: boolean;
  hasMfa: boolean;
  /** Active access keys. */
  keys: { id: string; createdAt: string; lastUsedAt: string | null }[];
}
export interface Bucket {
  name: string;
  region: string | null;
  /** Readable or writable by anyone, after every public-access block is applied. */
  public: boolean;
  hasLifecycle: boolean;
  /** Bytes in the Standard class; null when CloudWatch has no figure. */
  standardBytes: number | null;
}
/** A suggestion from AWS's own Cost Optimization Hub (when the customer has it switched on). */
export interface AwsSuggestion {
  resourceId: string;
  resourceType: string;
  region: string | null;
  action: string;
  current: string;
  recommended: string;
  effort: string;
  monthlySaving: number;
  currency: string;
}
export interface AccountInventory {
  root: { hasAccessKey: boolean; hasMfa: boolean };
  users: IamUser[];
  buckets: Bucket[];
  budgets: number;
  awsSuggestions: AwsSuggestion[];
}

export type RegionArea = keyof RegionInventory;
export type AccountArea = keyof AccountInventory;
export type Area = RegionArea | AccountArea;

export interface InventoryGap {
  area: Area;
  /** Null for account-wide areas. */
  region: string | null;
  /** Plain-language reason, without account details. */
  reason: string;
  /** True when only some items are missing: what was read is right, but the list is not complete. */
  partial?: boolean;
}

export interface AwsInventory {
  accountId: string;
  takenAt: string;
  regions: Record<string, RegionInventory>;
  account: AccountInventory;
  /** What could not be read. The value in the inventory is then empty and must not be trusted. */
  gaps: InventoryGap[];
}

export const METRIC_DAYS = 14;

export function emptyRegion(): RegionInventory {
  return {
    instances: [],
    usage: {},
    volumes: [],
    snapshots: [],
    images: [],
    launchTemplateImages: [],
    addresses: [],
    natGateways: [],
    loadBalancers: [],
    securityGroups: [],
    securityGroupsInUse: [],
    databases: [],
    functions: [],
    logGroups: [],
    auditTrail: false,
    threatDetection: false,
    diskEncryptionDefault: false,
    alarmedInstances: [],
    managedInstances: [],
    reservations: [],
  };
}

export function emptyAccount(): AccountInventory {
  return {
    root: { hasAccessKey: false, hasMfa: true },
    users: [],
    buckets: [],
    budgets: 0,
    awsSuggestions: [],
  };
}

export const AREA_LABELS: Record<Area, string> = {
  instances: 'Servers (EC2)',
  usage: 'Server usage (CloudWatch)',
  volumes: 'Disks (EBS)',
  snapshots: 'Disk snapshots',
  images: 'Machine images',
  launchTemplateImages: 'Launch templates',
  addresses: 'Elastic IP addresses',
  natGateways: 'NAT gateways',
  loadBalancers: 'Load balancers',
  securityGroups: 'Security groups',
  securityGroupsInUse: 'Network interfaces',
  databases: 'Databases (RDS)',
  functions: 'Lambda functions',
  logGroups: 'Log groups',
  auditTrail: 'CloudTrail',
  threatDetection: 'GuardDuty',
  diskEncryptionDefault: 'Default disk encryption',
  alarmedInstances: 'CloudWatch alarms',
  managedInstances: 'Systems Manager',
  reservations: 'Reserved Instances',
  root: 'Root user',
  users: 'IAM users',
  buckets: 'S3 buckets',
  budgets: 'AWS Budgets',
  awsSuggestions: 'AWS Cost Optimization Hub',
};
