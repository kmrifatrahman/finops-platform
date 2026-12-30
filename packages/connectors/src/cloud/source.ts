import { type BillingSource, BillingSourceError } from '../billing/types.js';
import { awsAccess, awsLoginAccess, createAwsBillingReader } from './aws-reader.js';
import { azureAccess, createAzureBillingReader } from './azure-reader.js';

export interface CloudSourceOptions {
  /** role: the customer's read-only role; login: the developer's own AWS login (never production). */
  awsAccessMode: 'role' | 'login';
  azurePlatformClientId?: string | undefined;
}

/** The customers' real billing exports (INGESTION_SOURCE=cloud), one reader per provider. */
export function createCloudSource(options: CloudSourceOptions): BillingSource {
  const aws = createAwsBillingReader(
    options.awsAccessMode === 'login' ? awsLoginAccess : awsAccess,
  );
  const azure = createAzureBillingReader(azureAccess(options.azurePlatformClientId));
  return {
    kind: 'cloud',
    async listFiles(connection, billingPeriodStart) {
      switch (connection.provider) {
        case 'aws':
          return aws.listFiles(connection, billingPeriodStart);
        case 'azure':
          return azure.listFiles(connection, billingPeriodStart);
        case 'gcp':
          throw new BillingSourceError('Loading Google Cloud bills is not available yet.');
      }
    },
  };
}
