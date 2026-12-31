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
  exportBucket: ['s3:ListBucket', 's3:GetBucketLocation'],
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

/** CloudFormation (JSON) creating the export bucket and a read-only role for CloudOpt. */
export function awsCloudFormation(
  input: AwsConnectionConfig,
  externalId: string,
  platform: PlatformIdentity,
): Record<string, unknown> {
  const c = awsConnectionConfigSchema.parse(input);
  if (!/^[A-Za-z0-9_+=,.@:/-]{2,1224}$/.test(externalId)) throw new Error('invalid external id');
  const bucketArn = `arn:aws:s3:::${c.exportBucket}`;
  const prefix = c.exportPrefix.replace(/\/$/, '');

  return {
    AWSTemplateFormatVersion: '2010-09-09',
    Description:
      'CloudOpt read-only access: a bucket for AWS Data Exports (FOCUS) and an IAM role CloudOpt ' +
      'can assume with an external ID. The role can only read; it cannot change any resource.',
    Resources: {
      CostExportBucket: {
        Type: 'AWS::S3::Bucket',
        DeletionPolicy: 'Retain',
        Properties: {
          BucketName: c.exportBucket,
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
        Properties: {
          Bucket: { Ref: 'CostExportBucket' },
          PolicyDocument: {
            Version: '2012-10-17',
            Statement: [
              {
                Sid: 'AllowAwsBillingExportsToDeliver',
                Effect: 'Allow',
                Principal: {
                  Service: ['billingreports.amazonaws.com', 'bcm-data-exports.amazonaws.com'],
                },
                Action: ['s3:PutObject', 's3:GetBucketPolicy'],
                Resource: [bucketArn, `${bucketArn}/*`],
                Condition: {
                  StringEquals: { 'aws:SourceAccount': c.accountId },
                  StringLike: {
                    'aws:SourceArn': [
                      `arn:aws:cur:us-east-1:${c.accountId}:definition/*`,
                      `arn:aws:bcm-data-exports:us-east-1:${c.accountId}:export/*`,
                    ],
                  },
                },
              },
              {
                Sid: 'DenyInsecureTransport',
                Effect: 'Deny',
                Principal: '*',
                Action: 's3:*',
                Resource: [bucketArn, `${bucketArn}/*`],
                Condition: { Bool: { 'aws:SecureTransport': 'false' } },
              },
            ],
          },
        },
      },
      CloudOptReadOnlyRole: {
        Type: 'AWS::IAM::Role',
        Properties: {
          RoleName: c.roleName,
          Description: 'Read-only access for CloudOpt cost analysis and account scans',
          MaxSessionDuration: 3600,
          AssumeRolePolicyDocument: {
            Version: '2012-10-17',
            Statement: [
              {
                Effect: 'Allow',
                Principal: { AWS: platform.awsPrincipalArn ?? PLACEHOLDER.aws },
                Action: 'sts:AssumeRole',
                Condition: { StringEquals: { 'sts:ExternalId': externalId } },
              },
            ],
          },
          Policies: [
            {
              PolicyName: 'CloudOptReadCostExport',
              PolicyDocument: {
                Version: '2012-10-17',
                Statement: [
                  {
                    Effect: 'Allow',
                    Action: [...AWS_ROLE_READ_ACTIONS.exportObjects],
                    Resource: `${bucketArn}/${prefix}/*`,
                  },
                  {
                    Effect: 'Allow',
                    Action: [...AWS_ROLE_READ_ACTIONS.exportBucket],
                    Resource: bucketArn,
                  },
                ],
              },
            },
            {
              PolicyName: 'CloudOptReadBillingMetadata',
              PolicyDocument: {
                Version: '2012-10-17',
                Statement: [
                  { Effect: 'Allow', Action: [...AWS_ROLE_READ_ACTIONS.billing], Resource: '*' },
                ],
              },
            },
            {
              PolicyName: 'CloudOptReadResourceSettings',
              PolicyDocument: {
                Version: '2012-10-17',
                Statement: [
                  { Effect: 'Allow', Action: [...AWS_ROLE_READ_ACTIONS.scan], Resource: '*' },
                ],
              },
            },
          ],
        },
      },
    },
    Outputs: {
      RoleArn: { Value: { 'Fn::GetAtt': ['CloudOptReadOnlyRole', 'Arn'] } },
      ExportLocation: { Value: `s3://${c.exportBucket}/${prefix}/` },
    },
  };
}

export function awsOnboarding(
  config: AwsConnectionConfig,
  externalId: string,
  platform: PlatformIdentity,
): Onboarding {
  const c = awsConnectionConfigSchema.parse(config);
  const template = awsCloudFormation(c, externalId, platform);
  return {
    provider: 'aws',
    warning: platform.awsPrincipalArn ? null : DEV_WARNING,
    steps: [
      `Sign in to AWS account ${c.accountId} with permission to create IAM roles and S3 buckets.`,
      'Deploy the CloudFormation template below, for example: aws cloudformation deploy ' +
        '--template-file cloudopt-aws.json --stack-name cloudopt-readonly --capabilities CAPABILITY_NAMED_IAM',
      'In Billing and Cost Management → Data Exports (us-east-1), create a "FOCUS" export as CSV with GZIP compression, ' +
        `delivered to s3://${c.exportBucket}/${c.exportPrefix}/, refreshed daily.`,
      `CloudOpt will assume ${awsRoleArn(c)} with external ID ${externalId}. ` +
        'The first export can take up to 24 hours to appear; then use "Test connection".',
    ],
    artifacts: [
      {
        kind: 'cloudformation',
        filename: 'cloudopt-aws.json',
        description: 'Export bucket plus a read-only IAM role for CloudOpt',
        content: JSON.stringify(template, null, 2) + '\n',
      },
    ],
  };
}
