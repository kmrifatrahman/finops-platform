import { type CreateConnection, type Onboarding } from '@finops/contracts';
import { awsOnboarding } from './aws.js';
import { azureOnboarding } from './azure.js';
import { gcpOnboarding } from './gcp.js';
import { checkPlatformIdentity, type PlatformIdentity } from './platform.js';

export * from './aws.js';
export * from './azure.js';
export * from './gcp.js';
export * from './platform.js';

/** Onboarding steps and read-only templates for one connection. */
export function onboardingFor(
  connection: CreateConnection & { externalId: string | null },
  platform: PlatformIdentity,
): Onboarding {
  checkPlatformIdentity(platform);
  switch (connection.provider) {
    case 'aws':
      if (!connection.externalId) throw new Error('AWS connection without external id');
      return awsOnboarding(connection.config, connection.externalId, platform);
    case 'azure':
      return azureOnboarding(connection.config, platform);
    case 'gcp':
      return gcpOnboarding(connection.config, platform);
  }
}
