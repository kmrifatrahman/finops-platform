import { DescribeTrailsCommand, GetTrailStatusCommand } from '@aws-sdk/client-cloudtrail';
import {
  DescribeAlarmsCommand,
  GetMetricDataCommand,
  type MetricDataQuery,
} from '@aws-sdk/client-cloudwatch';
import { DescribeLogGroupsCommand } from '@aws-sdk/client-cloudwatch-logs';
import {
  DescribeAddressesCommand,
  DescribeImagesCommand,
  DescribeInstancesCommand,
  DescribeLaunchTemplateVersionsCommand,
  DescribeNatGatewaysCommand,
  DescribeNetworkInterfacesCommand,
  DescribeReservedInstancesCommand,
  DescribeSecurityGroupsCommand,
  DescribeSnapshotsCommand,
  DescribeVolumesCommand,
  GetEbsEncryptionByDefaultCommand,
} from '@aws-sdk/client-ec2';
import {
  DescribeLoadBalancersCommand,
  DescribeTargetGroupsCommand,
  DescribeTargetHealthCommand,
} from '@aws-sdk/client-elastic-load-balancing-v2';
import { GetDetectorCommand, ListDetectorsCommand } from '@aws-sdk/client-guardduty';
import { ListFunctionsCommand } from '@aws-sdk/client-lambda';
import { DescribeDBInstancesCommand } from '@aws-sdk/client-rds';
import { DescribeInstanceInformationCommand } from '@aws-sdk/client-ssm';
import {
  type InstanceUsage,
  METRIC_DAYS,
  type RegionArea,
  type RegionInventory,
} from '@finops/recommendations';
import { type AwsScanClients } from './aws-clients.js';
import { allPages, inPool } from './pool.js';

const DAY_SECONDS = 86_400;
const iso = (d: Date | undefined) => d?.toISOString() ?? null;
const tagMap = (tags: { Key?: string | undefined; Value?: string | undefined }[] | undefined) =>
  Object.fromEntries((tags ?? []).flatMap((t) => (t.Key ? [[t.Key, t.Value ?? '']] : [])));
const nameOf = (tags: Record<string, string>) => tags.Name?.trim() || null;

/** "User initiated (2026-10-02 08:11:13 GMT)" → when the server was stopped. */
export function stoppedAt(reason: string | undefined): string | null {
  const match = /\((\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) GMT\)/.exec(reason ?? '');
  return match ? `${match[1] ?? ''}T${match[2] ?? ''}.000Z` : null;
}

/** Whole UTC days up to today, so every daily figure covers a full day. */
function metricWindow(now: Date, days: number) {
  const end = new Date(Math.floor(now.getTime() / 86_400_000) * 86_400_000);
  return { StartTime: new Date(end.getTime() - days * 86_400_000), EndTime: end };
}

/** Daily figures for up to thousands of metrics, 500 per call. The key names each series. */
export async function dailyMetrics(
  clients: AwsScanClients,
  region: string,
  now: Date,
  days: number,
  series: { key: string; namespace: string; metric: string; stat: string; dimensions: Record<string, string> }[], // prettier-ignore
): Promise<Map<string, number[]>> {
  const result = new Map<string, number[]>();
  for (let start = 0; start < series.length; start += 500) {
    const chunk = series.slice(start, start + 500);
    const queries: MetricDataQuery[] = chunk.map((s, i) => ({
      Id: `m${String(i)}`,
      ReturnData: true,
      MetricStat: {
        Period: DAY_SECONDS,
        Stat: s.stat,
        Metric: {
          Namespace: s.namespace,
          MetricName: s.metric,
          Dimensions: Object.entries(s.dimensions).map(([Name, Value]) => ({ Name, Value })),
        },
      },
    }));
    const pages = await allPages(async (NextToken) => {
      const out = await clients.cloudwatch(region).send(
        new GetMetricDataCommand({
          ...metricWindow(now, days),
          MetricDataQueries: queries,
          NextToken,
        }),
      );
      return { items: out.MetricDataResults, next: out.NextToken };
    });
    for (const r of pages) {
      const key = chunk[Number(r.Id?.slice(1))]?.key;
      if (key) result.set(key, [...(result.get(key) ?? []), ...(r.Values ?? [])]);
    }
  }
  return result;
}

const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;

async function instanceUsage(
  clients: AwsScanClients,
  region: string,
  now: Date,
  ids: string[],
): Promise<Record<string, InstanceUsage>> {
  const wanted = [
    ['cpu', 'CPUUtilization', 'Average'],
    ['max', 'CPUUtilization', 'Maximum'],
    ['in', 'NetworkIn', 'Sum'],
    ['out', 'NetworkOut', 'Sum'],
  ] as const;
  const data = await dailyMetrics(
    clients,
    region,
    now,
    METRIC_DAYS,
    ids.flatMap((id) =>
      wanted.map(([part, metric, stat]) => ({
        key: `${id} ${part}`,
        namespace: 'AWS/EC2',
        metric,
        stat,
        dimensions: { InstanceId: id },
      })),
    ),
  );
  const usage: Record<string, InstanceUsage> = {};
  for (const id of ids) {
    const cpu = data.get(`${id} cpu`) ?? [];
    if (cpu.length === 0) continue; // no figures: the rules then leave the server alone
    const sent = data.get(`${id} out`) ?? [];
    const received = data.get(`${id} in`) ?? [];
    usage[id] = {
      days: cpu.length,
      averageCpu: mean(cpu),
      maxCpu: Math.max(...(data.get(`${id} max`) ?? cpu)),
      busyDays: cpu.filter((v) => v >= 80).length,
      maxDailyNetworkBytes:
        sent.length === 0 ? Infinity : Math.max(...sent) + Math.max(0, ...received),
    };
  }
  return usage;
}

/** Whether a trail that is switched on covers a region; each trail's status is asked for once. */
export function trailReader(clients: AwsScanClients) {
  const logging = new Map<string, Promise<boolean>>();
  const isLogging = (arn: string, home: string, organisation: boolean) => {
    let known = logging.get(arn);
    if (!known) {
      known = clients
        .cloudtrail(home)
        .send(new GetTrailStatusCommand({ Name: arn }))
        .then((s) => s.IsLogging === true)
        .catch((error: unknown) => {
          // Only the owner of an organisation's trail may ask for its status.
          if (organisation) return true;
          throw error;
        });
      logging.set(arn, known);
    }
    return known;
  };
  return async (region: string): Promise<boolean> => {
    const { trailList } = await clients
      .cloudtrail(region)
      .send(new DescribeTrailsCommand({ includeShadowTrails: true }));
    for (const t of trailList ?? []) {
      if (!t.TrailARN) continue;
      const home = t.HomeRegion ?? region;
      if (!t.IsMultiRegionTrail && home !== region) continue;
      if (await isLogging(t.TrailARN, home, t.IsOrganizationTrail === true)) return true;
    }
    return false;
  };
}

export type RegionReaders = {
  [A in RegionArea]: (done: Partial<RegionInventory>) => Promise<RegionInventory[A]>;
};

/** Areas that need another area first (servers before their usage). All others run at once. */
export const SECOND_ROUND: ReadonlySet<RegionArea> = new Set(['usage']);

export function regionReaders(
  clients: AwsScanClients,
  region: string,
  now: Date,
  hasTrail: (region: string) => Promise<boolean>,
): RegionReaders {
  const ec2 = clients.ec2(region);
  return {
    instances: async () => {
      const reservations = await allPages(async (NextToken) => {
        const out = await ec2.send(new DescribeInstancesCommand({ MaxResults: 1000, NextToken }));
        return { items: out.Reservations, next: out.NextToken };
      });
      return reservations
        .flatMap((r) => r.Instances ?? [])
        .flatMap((i) => {
          const state = i.State?.Name ?? 'unknown';
          if (!i.InstanceId || state === 'terminated' || state === 'shutting-down') return [];
          const tags = tagMap(i.Tags);
          return [
            {
              id: i.InstanceId,
              name: nameOf(tags),
              type: i.InstanceType ?? 'unknown',
              arm: (i.Architecture ?? '').startsWith('arm64'),
              windows: /windows/i.test(i.PlatformDetails ?? i.Platform ?? ''),
              spot: i.InstanceLifecycle === 'spot',
              state,
              stoppedAt: state === 'stopped' ? stoppedAt(i.StateTransitionReason) : null,
              launchedAt: iso(i.LaunchTime),
              zone: i.Placement?.AvailabilityZone ?? null,
              imageId: i.ImageId ?? null,
              tokenRequired:
                i.MetadataOptions?.HttpTokens === 'required' ||
                i.MetadataOptions?.HttpEndpoint === 'disabled',
              volumeIds: (i.BlockDeviceMappings ?? []).flatMap((b) => b.Ebs?.VolumeId ?? []),
              tags,
            },
          ];
        });
    },
    usage: (done) =>
      instanceUsage(
        clients,
        region,
        now,
        (done.instances ?? []).filter((i) => i.state === 'running').map((i) => i.id),
      ),
    volumes: async () => {
      const volumes = await allPages(async (NextToken) => {
        const out = await ec2.send(new DescribeVolumesCommand({ MaxResults: 1000, NextToken }));
        return { items: out.Volumes, next: out.NextToken };
      });
      return volumes.flatMap((v) => {
        if (!v.VolumeId) return [];
        const tags = tagMap(v.Tags);
        return [
          {
            id: v.VolumeId,
            name: nameOf(tags),
            type: v.VolumeType ?? 'unknown',
            sizeGb: v.Size ?? 0,
            encrypted: v.Encrypted === true,
            attached: v.State !== 'available',
            createdAt: iso(v.CreateTime),
            tags,
          },
        ];
      });
    },
    snapshots: async () => {
      const snapshots = await allPages(async (NextToken) => {
        const out = await ec2.send(
          new DescribeSnapshotsCommand({ OwnerIds: ['self'], MaxResults: 1000, NextToken }),
        );
        return { items: out.Snapshots, next: out.NextToken };
      });
      return snapshots.flatMap((s) =>
        s.SnapshotId && s.StartTime
          ? [
              {
                id: s.SnapshotId,
                name: nameOf(tagMap(s.Tags)),
                description: s.Description?.trim() || null,
                volumeId: s.VolumeId ?? null,
                startedAt: s.StartTime.toISOString(),
                sizeGb: s.VolumeSize ?? 0,
              },
            ]
          : [],
      );
    },
    images: async () => {
      const images = await allPages(async (NextToken) => {
        const out = await ec2.send(
          new DescribeImagesCommand({ Owners: ['self'], MaxResults: 1000, NextToken }),
        );
        return { items: out.Images, next: out.NextToken };
      });
      return images.flatMap((i) =>
        i.ImageId && i.CreationDate
          ? [
              {
                id: i.ImageId,
                name: i.Name ?? null,
                createdAt: i.CreationDate,
                lastLaunchedAt: i.LastLaunchedTime ?? null,
                snapshotIds: (i.BlockDeviceMappings ?? []).flatMap((b) => b.Ebs?.SnapshotId ?? []),
              },
            ]
          : [],
      );
    },
    launchTemplateImages: async () => {
      const versions = await allPages(async (NextToken) => {
        const out = await ec2.send(
          new DescribeLaunchTemplateVersionsCommand({
            Versions: ['$Latest', '$Default'],
            NextToken,
          }),
        );
        return { items: out.LaunchTemplateVersions, next: out.NextToken };
      });
      return versions.flatMap((v) => v.LaunchTemplateData?.ImageId ?? []);
    },
    addresses: async () => {
      const out = await ec2.send(new DescribeAddressesCommand({}));
      return (out.Addresses ?? []).flatMap((a) =>
        a.AllocationId
          ? [
              {
                id: a.AllocationId,
                ip: a.PublicIp ?? a.CarrierIp ?? '',
                associated: a.AssociationId !== undefined,
              },
            ]
          : [],
      );
    },
    natGateways: async () => {
      const gateways = (
        await allPages(async (NextToken) => {
          const out = await ec2.send(
            new DescribeNatGatewaysCommand({ MaxResults: 1000, NextToken }),
          );
          return { items: out.NatGateways, next: out.NextToken };
        })
      ).filter((n) => n.State === 'available');
      if (gateways.length === 0) return [];
      const traffic = await dailyMetrics(
        clients,
        region,
        now,
        METRIC_DAYS,
        gateways.map((n) => ({
          key: n.NatGatewayId ?? '',
          namespace: 'AWS/NATGateway',
          metric: 'BytesOutToDestination',
          stat: 'Sum',
          dimensions: { NatGatewayId: n.NatGatewayId ?? '' },
        })),
      );
      return gateways.flatMap((n) => {
        if (!n.NatGatewayId) return [];
        const bytes = traffic.get(n.NatGatewayId) ?? [];
        return [
          {
            id: n.NatGatewayId,
            name: nameOf(tagMap(n.Tags)),
            createdAt: iso(n.CreateTime),
            bytesOut: bytes.length === 0 ? null : bytes.reduce((a, b) => a + b, 0),
          },
        ];
      });
    },
    loadBalancers: async () => {
      const elb = clients.elb(region);
      const balancers = await allPages(async (Marker) => {
        const out = await elb.send(new DescribeLoadBalancersCommand({ Marker }));
        return { items: out.LoadBalancers, next: out.NextMarker };
      });
      if (balancers.length === 0) return [];
      const groups = await allPages(async (Marker) => {
        const out = await elb.send(new DescribeTargetGroupsCommand({ Marker }));
        return { items: out.TargetGroups, next: out.NextMarker };
      });
      const targets = new Map<string, number>();
      await inPool(groups, 5, async (g) => {
        const out = await elb.send(
          new DescribeTargetHealthCommand({ TargetGroupArn: g.TargetGroupArn }),
        );
        for (const arn of g.LoadBalancerArns ?? [])
          targets.set(arn, (targets.get(arn) ?? 0) + (out.TargetHealthDescriptions?.length ?? 0));
      });
      return balancers.flatMap((b) =>
        b.LoadBalancerArn
          ? [
              {
                arn: b.LoadBalancerArn,
                name: b.LoadBalancerName ?? b.LoadBalancerArn,
                createdAt: iso(b.CreatedTime),
                targets: targets.get(b.LoadBalancerArn) ?? 0,
              },
            ]
          : [],
      );
    },
    securityGroups: async () => {
      const groups = await allPages(async (NextToken) => {
        const out = await ec2.send(
          new DescribeSecurityGroupsCommand({ MaxResults: 1000, NextToken }),
        );
        return { items: out.SecurityGroups, next: out.NextToken };
      });
      return groups.flatMap((g) =>
        g.GroupId
          ? [
              {
                id: g.GroupId,
                name: g.GroupName ?? g.GroupId,
                open: (g.IpPermissions ?? [])
                  .filter(
                    (p) =>
                      (p.IpRanges ?? []).some((r) => r.CidrIp === '0.0.0.0/0') ||
                      (p.Ipv6Ranges ?? []).some((r) => r.CidrIpv6 === '::/0'),
                  )
                  .map((p) => ({
                    protocol: p.IpProtocol ?? '-1',
                    from: p.FromPort ?? null,
                    to: p.ToPort ?? null,
                  })),
              },
            ]
          : [],
      );
    },
    securityGroupsInUse: async () => {
      const interfaces = await allPages(async (NextToken) => {
        const out = await ec2.send(
          new DescribeNetworkInterfacesCommand({ MaxResults: 1000, NextToken }),
        );
        return { items: out.NetworkInterfaces, next: out.NextToken };
      });
      return [
        ...new Set(interfaces.flatMap((n) => (n.Groups ?? []).flatMap((g) => g.GroupId ?? []))),
      ];
    },
    databases: async () => {
      const databases = await allPages(async (Marker) => {
        const out = await clients.rds(region).send(new DescribeDBInstancesCommand({ Marker }));
        return { items: out.DBInstances, next: out.Marker };
      });
      return databases.flatMap((d) =>
        d.DBInstanceIdentifier && d.DBInstanceArn
          ? [
              {
                id: d.DBInstanceIdentifier,
                arn: d.DBInstanceArn,
                engine: d.Engine ?? 'unknown',
                type: d.DBInstanceClass ?? 'unknown',
                multiZone: d.MultiAZ === true,
                cluster: Boolean(d.DBClusterIdentifier),
                public: d.PubliclyAccessible === true,
                encrypted: d.StorageEncrypted === true,
                backupDays: d.BackupRetentionPeriod ?? 0,
                tags: tagMap(d.TagList),
              },
            ]
          : [],
      );
    },
    functions: async () => {
      const functions = await allPages(async (Marker) => {
        const out = await clients.lambda(region).send(new ListFunctionsCommand({ Marker }));
        return { items: out.Functions, next: out.NextMarker };
      });
      return functions.flatMap((f) =>
        f.FunctionName && f.FunctionArn
          ? [
              {
                name: f.FunctionName,
                arn: f.FunctionArn,
                runtime: f.Runtime ?? null,
                arm: (f.Architectures ?? []).includes('arm64'),
              },
            ]
          : [],
      );
    },
    logGroups: async () => {
      const groups = await allPages(async (nextToken) => {
        const out = await clients.logs(region).send(new DescribeLogGroupsCommand({ nextToken }));
        return { items: out.logGroups, next: out.nextToken };
      });
      return groups.flatMap((g) =>
        g.logGroupName
          ? [
              {
                name: g.logGroupName,
                retentionDays: g.retentionInDays ?? null,
                storedBytes: g.storedBytes ?? 0,
              },
            ]
          : [],
      );
    },
    auditTrail: () => hasTrail(region),
    threatDetection: async () => {
      const guardduty = clients.guardduty(region);
      const { DetectorIds } = await guardduty.send(new ListDetectorsCommand({}));
      for (const DetectorId of DetectorIds ?? []) {
        const detector = await guardduty.send(new GetDetectorCommand({ DetectorId }));
        if (detector.Status === 'ENABLED') return true;
      }
      return false;
    },
    diskEncryptionDefault: async () =>
      (await ec2.send(new GetEbsEncryptionByDefaultCommand({}))).EbsEncryptionByDefault === true,
    alarmedInstances: async () => {
      const alarms = await allPages(async (NextToken) => {
        const out = await clients
          .cloudwatch(region)
          .send(new DescribeAlarmsCommand({ AlarmTypes: ['MetricAlarm'], NextToken }));
        return { items: out.MetricAlarms, next: out.NextToken };
      });
      const dimensions = alarms.flatMap((a) => [
        ...(a.Dimensions ?? []),
        ...(a.Metrics ?? []).flatMap((m) => m.MetricStat?.Metric?.Dimensions ?? []),
      ]);
      return [
        ...new Set(dimensions.flatMap((d) => (d.Name === 'InstanceId' && d.Value ? d.Value : []))),
      ];
    },
    managedInstances: async () => {
      const known = await allPages(async (NextToken) => {
        const out = await clients
          .ssm(region)
          .send(new DescribeInstanceInformationCommand({ NextToken }));
        return { items: out.InstanceInformationList, next: out.NextToken };
      });
      return known.flatMap((i) => i.InstanceId ?? []);
    },
    reservations: async () => {
      const out = await ec2.send(
        new DescribeReservedInstancesCommand({ Filters: [{ Name: 'state', Values: ['active'] }] }),
      );
      return (out.ReservedInstances ?? []).flatMap((r) =>
        r.ReservedInstancesId && r.End
          ? [
              {
                id: r.ReservedInstancesId,
                type: r.InstanceType ?? 'unknown',
                count: r.InstanceCount ?? 1,
                endsAt: r.End.toISOString(),
              },
            ]
          : [],
      );
    },
  };
}
