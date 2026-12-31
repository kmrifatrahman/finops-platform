import { BudgetsClient } from '@aws-sdk/client-budgets';
import { CloudTrailClient } from '@aws-sdk/client-cloudtrail';
import { CloudWatchClient } from '@aws-sdk/client-cloudwatch';
import { CloudWatchLogsClient } from '@aws-sdk/client-cloudwatch-logs';
import { CostOptimizationHubClient } from '@aws-sdk/client-cost-optimization-hub';
import { EC2Client } from '@aws-sdk/client-ec2';
import { ElasticLoadBalancingV2Client } from '@aws-sdk/client-elastic-load-balancing-v2';
import { GuardDutyClient } from '@aws-sdk/client-guardduty';
import { IAMClient } from '@aws-sdk/client-iam';
import { LambdaClient } from '@aws-sdk/client-lambda';
import { RDSClient } from '@aws-sdk/client-rds';
import { S3Client } from '@aws-sdk/client-s3';
import { S3ControlClient } from '@aws-sdk/client-s3-control';
import { SSMClient } from '@aws-sdk/client-ssm';
import { readOnlyClient } from '../cloud/aws-guard.js';
import { type AwsTemporaryCredentials } from '../cloud/credentials.js';

/** One client per service and region, each limited to the read operations in aws-guard.ts. */
export function awsScanClients(credentials?: () => Promise<AwsTemporaryCredentials>) {
  const cache = new Map<string, unknown>();
  const once = <C>(key: string, make: () => C): C => {
    let client = cache.get(key) as C | undefined;
    if (!client) cache.set(key, (client = make()));
    return client;
  };
  const config = (region: string) => ({
    region,
    maxAttempts: 5,
    requestHandler: { connectionTimeout: 5_000, requestTimeout: 30_000 },
    ...(credentials ? { credentials } : {}),
  });
  return {
    ec2: (r: string) => once(`ec2 ${r}`, () => readOnlyClient(new EC2Client(config(r)))),
    cloudwatch: (r: string) =>
      once(`cw ${r}`, () => readOnlyClient(new CloudWatchClient(config(r)))),
    logs: (r: string) =>
      once(`logs ${r}`, () => readOnlyClient(new CloudWatchLogsClient(config(r)))),
    elb: (r: string) =>
      once(`elb ${r}`, () => readOnlyClient(new ElasticLoadBalancingV2Client(config(r)))),
    rds: (r: string) => once(`rds ${r}`, () => readOnlyClient(new RDSClient(config(r)))),
    lambda: (r: string) => once(`lambda ${r}`, () => readOnlyClient(new LambdaClient(config(r)))),
    cloudtrail: (r: string) =>
      once(`trail ${r}`, () => readOnlyClient(new CloudTrailClient(config(r)))),
    guardduty: (r: string) => once(`gd ${r}`, () => readOnlyClient(new GuardDutyClient(config(r)))),
    ssm: (r: string) => once(`ssm ${r}`, () => readOnlyClient(new SSMClient(config(r)))),
    s3: (r: string) => once(`s3 ${r}`, () => readOnlyClient(new S3Client(config(r)))),
    s3control: (r: string) =>
      once(`s3c ${r}`, () => readOnlyClient(new S3ControlClient(config(r)))),
    // Account-wide services answer in us-east-1.
    iam: () => once('iam', () => readOnlyClient(new IAMClient(config('us-east-1')))),
    budgets: () => once('budgets', () => readOnlyClient(new BudgetsClient(config('us-east-1')))),
    costHub: () =>
      once('hub', () => readOnlyClient(new CostOptimizationHubClient(config('us-east-1')))),
    /** Closes all connections. */
    destroy: () => {
      for (const client of cache.values()) (client as { destroy(): void }).destroy();
    },
  };
}
export type AwsScanClients = ReturnType<typeof awsScanClients>;
