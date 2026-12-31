import {
  type AwsConnectionConfig,
  awsConnectionConfigSchema,
  type Onboarding,
} from '@finops/contracts';
import { DEV_WARNING, PLACEHOLDER, type PlatformIdentity } from './platform.js';

/**
 * Everything the CloudOpt role may do: read the cost export, billing/organisation metadata, and
 * resource settings and usage figures. Never the contents of files, databases, logs or secrets.
 */
export const AWS_ROLE_READ_ACTIONS = {
  exportObjects: ['s3:GetObject'],
  exportLocation: ['s3:GetBucketLocation'],
  exportList: ['s3:ListBucket'],
  billing: [
    'ce:Describe*',
    'ce:Get*',
    'ce:List*',
    'bcm-data-exports:GetExport',
    'bcm-data-exports:ListExports',
    'cur:DescribeReportDefinitions',
    'organizations:Describe*',
    'organizations:List*',
  ],
  /** One entry per operation the scan sends (scan/), so nothing is granted that is not used. */
  scan: [
    'budgets:ViewBudget',
    'cloudtrail:DescribeTrails',
    'cloudtrail:GetTrailStatus',
    'cloudwatch:DescribeAlarms',
    'cloudwatch:GetMetricData',
    'cost-optimization-hub:ListRecommendations',
    'ec2:DescribeAddresses',
    'ec2:DescribeImages',
    'ec2:DescribeInstances',
    'ec2:DescribeLaunchTemplateVersions',
    'ec2:DescribeNatGateways',
    'ec2:DescribeNetworkInterfaces',
    'ec2:DescribeRegions',
    'ec2:DescribeReservedInstances',
    'ec2:DescribeSecurityGroups',
    'ec2:DescribeSnapshots',
    'ec2:DescribeVolumes',
    'ec2:GetEbsEncryptionByDefault',
    'elasticloadbalancing:DescribeLoadBalancers',
    'elasticloadbalancing:DescribeTargetGroups',
    'elasticloadbalancing:DescribeTargetHealth',
    'guardduty:GetDetector',
    'guardduty:ListDetectors',
    'iam:GetAccessKeyLastUsed',
    'iam:GetAccountSummary',
    'iam:GetLoginProfile',
    'iam:ListAccessKeys',
    'iam:ListMFADevices',
    'iam:ListUsers',
    'lambda:ListFunctions',
    'logs:DescribeLogGroups',
    'rds:DescribeDBInstances',
    's3:GetAccountPublicAccessBlock',
    's3:GetBucketAcl',
    's3:GetBucketPolicyStatus',
    's3:GetBucketPublicAccessBlock',
    's3:GetLifecycleConfiguration',
    's3:ListAllMyBuckets',
    'ssm:DescribeInstanceInformation',
  ],
} as const;

export function awsRoleArn(config: AwsConnectionConfig): string {
  return `arn:aws:iam::${config.accountId}:role/${config.roleName}`;
}

/** The bill columns CloudOpt loads (FOCUS_MAPPING in @finops/analytics); all exist in AWS's table. */
export const AWS_FOCUS_COLUMNS = [
  'AvailabilityZone',
  'BilledCost',
  'BillingAccountId',
  'BillingAccountName',
  'BillingCurrency',
  'ChargeCategory',
  'ChargeClass',
  'ChargeDescription',
  'ChargePeriodEnd',
  'ChargePeriodStart',
  'CommitmentDiscountId',
  'CommitmentDiscountType',
  'ConsumedQuantity',
  'ConsumedUnit',
  'EffectiveCost',
  'ListCost',
  'PricingCategory',
  'RegionId',
  'ResourceId',
  'ResourceName',
  'ResourceType',
  'ServiceCategory',
  'ServiceName',
  'SkuId',
  'SubAccountId',
  'SubAccountName',
  'Tags',
] as const;

const EXTERNAL_ID = '[A-Za-z0-9_+=,.@:/-]{16,1224}';
const STACK_NAME = 'cloudopt-readonly';
/** AWS offers cost exports in this region only. */
const STACK_REGION = 'us-east-1';

type Parameter = 'ExternalId' | 'CreateExport' | 'ExportBucket' | 'ExportPrefix' | 'RoleName';

/**
 * The CloudFormation template (JSON) for every customer: a read-only role and, unless the customer
 * already has one, a bucket with a daily cost export. Holds nothing about a customer, so one public
 * copy serves the "Open AWS" link, which passes the values. The principal is fixed on purpose: a
 * link cannot make the role trust someone else.
 */
export function awsTemplate(platform: PlatformIdentity): {
  Parameters: Record<Parameter, Record<string, unknown>>;
  Resources: Record<string, unknown>;
  [section: string]: unknown;
} {
  const sub = (text: string) => ({ 'Fn::Sub': text });
  const bucketArn = sub('arn:aws:s3:::${ExportBucket}');
  const filesArn = sub('arn:aws:s3:::${ExportBucket}/${ExportPrefix}/*');
  const allow = (Action: readonly string[], Resource: unknown, Condition?: unknown) => ({
    Effect: 'Allow',
    Action: [...Action],
    Resource,
    ...(Condition ? { Condition } : {}),
  });
  const policy = (PolicyName: string, ...Statement: unknown[]) => ({
    PolicyName,
    PolicyDocument: { Version: '2012-10-17', Statement },
  });

  return {
    AWSTemplateFormatVersion: '2010-09-09',
    Description:
      'CloudOpt read-only access: an IAM role CloudOpt can use with an external ID and, if wanted, ' +
      'a daily cost export in a bucket of its own. The role can only read; it cannot change anything.',
    Parameters: {
      ExternalId: {
        Type: 'String',
        Description: 'Belongs to your CloudOpt connection. Do not change it.',
        AllowedPattern: `^${EXTERNAL_ID}$`,
      },
      CreateExport: {
        Type: 'String',
        Description: 'yes: create the bucket and the cost export. no: you already have them.',
        AllowedValues: ['yes', 'no'],
        Default: 'yes',
      },
      ExportBucket: {
        Type: 'String',
        Description: 'S3 bucket of the cost export.',
        AllowedPattern: '^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$',
      },
      ExportPrefix: {
        Type: 'String',
        Description: 'Folder of the cost export in that bucket.',
        AllowedPattern: '^[A-Za-z0-9_-][A-Za-z0-9_./-]*[A-Za-z0-9_-]$|^[A-Za-z0-9_-]$',
        Default: 'cloudopt/focus',
      },
      RoleName: {
        Type: 'String',
        Description: 'Name of the read-only role.',
        AllowedPattern: '^[A-Za-z0-9_+=,.@-]{1,64}$',
        Default: 'CloudOptReadOnly',
      },
    },
    Conditions: { WithExport: { 'Fn::Equals': [{ Ref: 'CreateExport' }, 'yes'] } },
    Resources: {
      CostExportBucket: {
        Type: 'AWS::S3::Bucket',
        Condition: 'WithExport',
        // Bills stay when the stack is deleted, but a failed first try leaves nothing behind.
        DeletionPolicy: 'RetainExceptOnCreate',
        UpdateReplacePolicy: 'Retain',
        Properties: {
          BucketName: { Ref: 'ExportBucket' },
          OwnershipControls: { Rules: [{ ObjectOwnership: 'BucketOwnerEnforced' }] },
          PublicAccessBlockConfiguration: {
            BlockPublicAcls: true,
            BlockPublicPolicy: true,
            IgnorePublicAcls: true,
            RestrictPublicBuckets: true,
          },
          BucketEncryption: {
            ServerSideEncryptionConfiguration: [
              { ServerSideEncryptionByDefault: { SSEAlgorithm: 'AES256' } },
            ],
          },
        },
      },
      CostExportBucketPolicy: {
        Type: 'AWS::S3::BucketPolicy',
        Condition: 'WithExport',
        Properties: {
          Bucket: { Ref: 'CostExportBucket' },
          PolicyDocument: {
            Version: '2012-10-17',
            Statement: [
              {
                Sid: 'AllowAwsToDeliverTheExport',
                Effect: 'Allow',
                Principal: { Service: ['bcm-data-exports.amazonaws.com'] },
                Action: ['s3:PutObject'],
                Resource: sub('arn:aws:s3:::${ExportBucket}/*'),
                Condition: {
                  StringEquals: { 'aws:SourceAccount': { Ref: 'AWS::AccountId' } },
                  ArnLike: {
                    'aws:SourceArn': sub(
                      `arn:aws:bcm-data-exports:${STACK_REGION}:\${AWS::AccountId}:export/*`,
                    ),
                  },
                },
              },
              {
                Sid: 'DenyInsecureTransport',
                Effect: 'Deny',
                Principal: '*',
                Action: 's3:*',
                Resource: [bucketArn, sub('arn:aws:s3:::${ExportBucket}/*')],
                Condition: { Bool: { 'aws:SecureTransport': 'false' } },
              },
            ],
          },
        },
      },
      CostExport: {
        Type: 'AWS::BCMDataExports::Export',
        Condition: 'WithExport',
        DependsOn: 'CostExportBucketPolicy',
        Properties: {
          Export: {
            // The stack's own id in the name: a second stack in the account gets its own export.
            Name: {
              'Fn::Join': [
                '-',
                [
                  'cloudopt-focus',
                  {
                    'Fn::Select': [
                      0,
                      {
                        'Fn::Split': [
                          '-',
                          { 'Fn::Select': [2, { 'Fn::Split': ['/', { Ref: 'AWS::StackId' }] }] },
                        ],
                      },
                    ],
                  },
                ],
              ],
            },
            Description: 'Daily costs for CloudOpt (FOCUS 1.0)',
            DataQuery: {
              QueryStatement: `SELECT ${AWS_FOCUS_COLUMNS.join(', ')} FROM FOCUS_1_0_AWS`,
            },
            DestinationConfigurations: {
              S3Destination: {
                S3Bucket: { Ref: 'CostExportBucket' },
                S3Prefix: { Ref: 'ExportPrefix' },
                S3Region: STACK_REGION,
                S3OutputConfigurations: {
                  Compression: 'GZIP',
                  Format: 'TEXT_OR_CSV',
                  OutputType: 'CUSTOM',
                  Overwrite: 'OVERWRITE_REPORT',
                },
              },
            },
            RefreshCadence: { Frequency: 'SYNCHRONOUS' },
          },
        },
      },
      CloudOptReadOnlyRole: {
        Type: 'AWS::IAM::Role',
        Properties: {
          RoleName: { Ref: 'RoleName' },
          Description: 'Read-only access for CloudOpt cost analysis and account scans',
          MaxSessionDuration: 3600,
          AssumeRolePolicyDocument: {
            Version: '2012-10-17',
            Statement: [
              {
                Effect: 'Allow',
                Principal: { AWS: platform.awsPrincipalArn ?? PLACEHOLDER.aws },
                Action: 'sts:AssumeRole',
                Condition: { StringEquals: { 'sts:ExternalId': { Ref: 'ExternalId' } } },
              },
            ],
          },
          Policies: [
            policy(
              'CloudOptReadCostExport',
              allow(AWS_ROLE_READ_ACTIONS.exportObjects, filesArn),
              allow(AWS_ROLE_READ_ACTIONS.exportLocation, bucketArn),
              // The customer's bucket may hold other files: not even their names are visible.
              allow(AWS_ROLE_READ_ACTIONS.exportList, bucketArn, {
                StringLike: { 's3:prefix': sub('${ExportPrefix}/*') },
              }),
            ),
            policy('CloudOptReadBillingMetadata', allow(AWS_ROLE_READ_ACTIONS.billing, '*')),
            policy('CloudOptReadResourceSettings', allow(AWS_ROLE_READ_ACTIONS.scan, '*')),
          ],
        },
      },
    },
    Outputs: {
      RoleArn: { Value: { 'Fn::GetAtt': ['CloudOptReadOnlyRole', 'Arn'] } },
      ExportLocation: { Value: sub('s3://${ExportBucket}/${ExportPrefix}/') },
    },
  };
}

function parameterValues(c: AwsConnectionConfig, externalId: string): Record<Parameter, string> {
  if (!new RegExp(`^${EXTERNAL_ID}$`).test(externalId)) throw new Error('invalid external id');
  return {
    ExternalId: externalId,
    CreateExport: c.exportSetup === 'create' ? 'yes' : 'no',
    ExportBucket: c.exportBucket,
    ExportPrefix: c.exportPrefix,
    RoleName: c.roleName,
  };
}

/** The same template with one connection's values filled in, to review or deploy by hand. */
export function awsCloudFormation(
  input: AwsConnectionConfig,
  externalId: string,
  platform: PlatformIdentity,
): ReturnType<typeof awsTemplate> {
  const values = parameterValues(awsConnectionConfigSchema.parse(input), externalId);
  const template = awsTemplate(platform);
  for (const [name, value] of Object.entries(values)) {
    template.Parameters[name as Parameter].Default = value;
  }
  return template;
}

/** CloudFormation "quick create" link: the customer sees the filled-in stack and confirms it. */
export function awsLaunchUrl(
  config: AwsConnectionConfig,
  externalId: string,
  platform: PlatformIdentity,
): string | null {
  // Without our identity the template would hold a placeholder nobody can use.
  if (!platform.awsTemplateUrl || !platform.awsPrincipalArn) return null;
  const query = [
    ['templateURL', platform.awsTemplateUrl],
    ['stackName', STACK_NAME],
    ...Object.entries(parameterValues(config, externalId)).map(([k, v]) => [`param_${k}`, v]),
  ].map(([k = '', v = '']) => `${k}=${encodeURIComponent(v)}`);
  return (
    `https://${STACK_REGION}.console.aws.amazon.com/cloudformation/home?region=${STACK_REGION}` +
    `#/stacks/create/review?${query.join('&')}`
  );
}

export function awsOnboarding(
  config: AwsConnectionConfig,
  externalId: string,
  platform: PlatformIdentity,
): Onboarding {
  const c = awsConnectionConfigSchema.parse(config);
  const creates = c.exportSetup === 'create';
  const launchUrl = awsLaunchUrl(c, externalId, platform);
  const what = creates ? 'a read-only role and a daily cost export' : 'a read-only role';
  return {
    provider: 'aws',
    warning: platform.awsPrincipalArn ? null : DEV_WARNING,
    launchUrl,
    steps: [
      `Sign in to AWS account ${c.accountId} as someone who may create IAM roles${creates ? ', S3 buckets and cost exports' : ''}.`,
      launchUrl
        ? `Click "Open AWS". AWS shows a stack with everything filled in; it creates ${what}. Change nothing, tick the box about IAM resources with custom names, and click "Create stack".`
        : `Deploy the CloudFormation template below; it creates ${what}. For example: aws cloudformation deploy ` +
          `--template-file cloudopt-aws.json --stack-name ${STACK_NAME} --region ${STACK_REGION} --capabilities CAPABILITY_NAMED_IAM`,
      'Wait until AWS shows CREATE_COMPLETE (a minute or two). Then click "Check connection" here, or wait: CloudOpt also looks by itself every few minutes.',
      creates
        ? 'Recommendations start right away. AWS delivers the first bills within 24 hours; CloudOpt loads them by itself.'
        : `Recommendations and bills start right away. CloudOpt reads the bills from s3://${c.exportBucket}/${c.exportPrefix}/.`,
    ],
    artifacts: [
      {
        kind: 'cloudformation',
        filename: 'cloudopt-aws.json',
        description: `Creates ${what} for CloudOpt`,
        content: JSON.stringify(awsCloudFormation(c, externalId, platform), null, 2) + '\n',
      },
    ],
  };
}
