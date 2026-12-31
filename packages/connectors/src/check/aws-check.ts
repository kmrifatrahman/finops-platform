import { DescribeBudgetsCommand } from '@aws-sdk/client-budgets';
import { DescribeTrailsCommand } from '@aws-sdk/client-cloudtrail';
import { DescribeAlarmsCommand } from '@aws-sdk/client-cloudwatch';
import { DescribeLogGroupsCommand } from '@aws-sdk/client-cloudwatch-logs';
import { ListRecommendationsCommand } from '@aws-sdk/client-cost-optimization-hub';
import {
  DescribeInstancesCommand,
  DescribeRegionsCommand,
  DescribeVolumesCommand,
} from '@aws-sdk/client-ec2';
import { DescribeLoadBalancersCommand } from '@aws-sdk/client-elastic-load-balancing-v2';
import { ListDetectorsCommand } from '@aws-sdk/client-guardduty';
import { GetAccountSummaryCommand, ListUsersCommand } from '@aws-sdk/client-iam';
import { ListFunctionsCommand } from '@aws-sdk/client-lambda';
import { DescribeDBInstancesCommand } from '@aws-sdk/client-rds';
import { ListBucketsCommand } from '@aws-sdk/client-s3';
import { DescribeInstanceInformationCommand } from '@aws-sdk/client-ssm';
import {
  type AwsConnectionConfig,
  awsConnectionConfigSchema,
  type ConnectionCheckItem,
} from '@finops/contracts';
import { BillingSourceError, type SourceConnection } from '../billing/types.js';
import {
  type AwsAccess,
  awsAccess,
  awsErrorName,
  awsLoginAccess,
  awsSourceError,
  createAwsBillingReader,
} from '../cloud/aws-reader.js';
import { type AwsTemporaryCredentials } from '../cloud/credentials.js';
import { type AwsScanClients, awsScanClients } from '../scan/aws-clients.js';

/** Checks one connection: can CloudOpt get in, find the bills and read the settings? */
export interface ConnectionChecker {
  readonly kind: 'sample' | 'cloud';
  check(connection: SourceConnection, now: Date): Promise<ConnectionCheckItem[]>;
}

const item = (
  id: ConnectionCheckItem['id'],
  status: ConnectionCheckItem['status'],
  message: string,
  missing: string[] = [],
): ConnectionCheckItem => ({ id, status, message, missing });

const DENIED = /AccessDenied|Unauthorized|Forbidden|AuthFailure/i;
const REGION = 'us-east-1';

/** One small read per service a scan uses, named after the permission it needs. */
const PROBES: Record<string, (c: AwsScanClients, accountId: string) => Promise<unknown>> = {
  'budgets:ViewBudget': (c, AccountId) =>
    c.budgets().send(new DescribeBudgetsCommand({ AccountId, MaxResults: 1 })),
  'cloudtrail:DescribeTrails': (c) => c.cloudtrail(REGION).send(new DescribeTrailsCommand({})),
  'cloudwatch:DescribeAlarms': (c) =>
    c.cloudwatch(REGION).send(new DescribeAlarmsCommand({ MaxRecords: 1 })),
  'cost-optimization-hub:ListRecommendations': (c) =>
    c.costHub().send(new ListRecommendationsCommand({ maxResults: 1 })),
  'ec2:DescribeInstances': (c) =>
    c.ec2(REGION).send(new DescribeInstancesCommand({ MaxResults: 5 })),
  'ec2:DescribeVolumes': (c) => c.ec2(REGION).send(new DescribeVolumesCommand({ MaxResults: 5 })),
  'elasticloadbalancing:DescribeLoadBalancers': (c) =>
    c.elb(REGION).send(new DescribeLoadBalancersCommand({ PageSize: 1 })),
  'guardduty:ListDetectors': (c) =>
    c.guardduty(REGION).send(new ListDetectorsCommand({ MaxResults: 1 })),
  'iam:GetAccountSummary': (c) => c.iam().send(new GetAccountSummaryCommand({})),
  'iam:ListUsers': (c) => c.iam().send(new ListUsersCommand({ MaxItems: 1 })),
  'lambda:ListFunctions': (c) => c.lambda(REGION).send(new ListFunctionsCommand({ MaxItems: 1 })),
  'logs:DescribeLogGroups': (c) => c.logs(REGION).send(new DescribeLogGroupsCommand({ limit: 1 })),
  'rds:DescribeDBInstances': (c) =>
    c.rds(REGION).send(new DescribeDBInstancesCommand({ MaxRecords: 20 })),
  's3:ListAllMyBuckets': (c) => c.s3(REGION).send(new ListBucketsCommand({ MaxBuckets: 1 })),
  'ssm:DescribeInstanceInformation': (c) =>
    c.ssm(REGION).send(new DescribeInstanceInformationCommand({ MaxResults: 5 })),
};

async function checkSettings(
  clients: AwsScanClients,
  accountId: string,
): Promise<ConnectionCheckItem> {
  try {
    await clients.ec2(REGION).send(new DescribeRegionsCommand({}));
  } catch (error) {
    if (!DENIED.test(awsErrorName(error))) throw error;
    return item(
      'settings',
      'failed',
      'CloudOpt has no permission to read your resource settings. Deploy the latest CloudOpt template for this connection. If that does not help, a policy of your AWS organisation blocks it.',
      ['ec2:DescribeRegions'],
    );
  }
  const missing: string[] = [];
  await Promise.all(
    Object.entries(PROBES).map(async ([permission, probe]) => {
      try {
        await probe(clients, accountId);
      } catch (error) {
        // Other errors (a service that is switched off, a busy API) say nothing about permissions.
        const text = error instanceof Error ? error.message : '';
        if (DENIED.test(awsErrorName(error)) && !/enroll/i.test(text)) missing.push(permission);
      }
    }),
  );
  return missing.length === 0
    ? item('settings', 'passed', 'CloudOpt can read your resource settings and usage figures.')
    : item(
        'settings',
        'warning',
        'CloudOpt can scan, but not everything: some permissions are missing. Deploy the latest CloudOpt template for this connection. If that does not help, a policy of your AWS organisation blocks them.',
        missing.sort(),
      );
}

const month = (now: Date, back: number) =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1)).toISOString().slice(0, 10);

async function checkBills(
  connection: SourceConnection,
  config: AwsConnectionConfig,
  access: AwsAccess,
  now: Date,
): Promise<ConnectionCheckItem> {
  const reader = createAwsBillingReader(() => access);
  const where = `s3://${config.exportBucket}/${config.exportPrefix}/`;
  try {
    for (const back of [0, 1]) {
      const files = await reader.listFiles(connection, month(now, back));
      if (files.length > 0)
        return item('bills', 'passed', `CloudOpt found your bills in ${where}.`);
    }
  } catch (error) {
    if (!(error instanceof BillingSourceError)) throw error;
    return item('bills', 'failed', error.userMessage);
  }
  return item(
    'bills',
    'waiting',
    `There are no bills in ${where} yet. AWS delivers the first ones within 24 hours; CloudOpt loads them by itself.` +
      (config.exportSetup === 'existing'
        ? ' If your export is older than that, check its bucket and prefix.'
        : ''),
  );
}

/** Every step only reads. Failures the customer can fix become results; all others are thrown. */
export async function checkAwsConnection(options: {
  connection: SourceConnection;
  access: AwsAccess;
  clients: AwsScanClients;
  now: Date;
  login?: boolean;
}): Promise<ConnectionCheckItem[]> {
  const { connection, access, clients, now } = options;
  const config = awsConnectionConfigSchema.parse(connection.config);
  try {
    await access.credentials();
  } catch (raw) {
    const error = awsSourceError(raw, 'assume-role', config);
    if (!(error instanceof BillingSourceError)) throw error;
    return [
      item('access', 'failed', error.userMessage),
      item('bills', 'skipped', 'Checked once CloudOpt has access.'),
      item('settings', 'skipped', 'Checked once CloudOpt has access.'),
    ];
  }
  const [bills, settings] = await Promise.all([
    checkBills(connection, config, access, now),
    checkSettings(clients, config.accountId),
  ]);
  return [
    item(
      'access',
      'passed',
      options.login
        ? `This computer is signed in to AWS account ${config.accountId} (development).`
        : `CloudOpt can use its read-only role in AWS account ${config.accountId}.`,
    ),
    bills,
    settings,
  ];
}

export function createCloudChecker(options: {
  awsAccessMode: 'role' | 'login';
}): ConnectionChecker {
  const login = options.awsAccessMode === 'login';
  return {
    kind: 'cloud',
    async check(connection, now) {
      const config = awsConnectionConfigSchema.parse(connection.config);
      const access = (login ? awsLoginAccess : awsAccess)(connection, config);
      const clients = awsScanClients(
        login ? undefined : (access.credentials as () => Promise<AwsTemporaryCredentials>),
      );
      try {
        return await checkAwsConnection({ connection, access, clients, now, login });
      } finally {
        clients.destroy();
      }
    },
  };
}

export function createSampleChecker(): ConnectionChecker {
  return {
    kind: 'sample',
    check: () =>
      Promise.resolve([
        item('access', 'passed', 'Sample account: no real access is needed.'),
        item('bills', 'passed', 'Sample bills are ready.'),
        item('settings', 'passed', 'Sample resources are ready.'),
      ]),
  };
}
