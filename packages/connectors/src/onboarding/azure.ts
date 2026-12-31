import {
  type AzureConnectionConfig,
  azureConnectionConfigSchema,
  type Onboarding,
} from '@finops/contracts';
import { DEV_WARNING, PLACEHOLDER, type PlatformIdentity } from './platform.js';

/** Built-in Azure roles granted to CloudOpt. All read-only. */
export const AZURE_READ_ROLES = {
  Reader: 'acdd72a7-3385-48ef-bd42-f606fba81ae7',
  'Cost Management Reader': '72fafb9e-0641-4937-9268-a91bfd8191a3',
  'Monitoring Reader': '43d0d8ad-25c7-4714-9337-8ba259a9fe05',
  'Storage Blob Data Reader': '2a2b9908-6ea1-4ae2-8e65-a410df84e7d1',
} as const;

function mainBicep(c: AzureConnectionConfig): string {
  return `// CloudOpt read-only access for subscription ${c.subscriptionId}.
// Grants Reader, Cost Management Reader and Monitoring Reader on the subscription, and creates a
// storage account for the Cost Management FOCUS export that CloudOpt can only read.
targetScope = 'subscription'

@description('Object ID of the CloudOpt service principal in your Entra tenant (created by admin consent).')
param platformPrincipalId string

param exportResourceGroup string = 'cloudopt-exports'
param location string = '${c.location}'

var subscriptionRoles = [
  '${AZURE_READ_ROLES.Reader}' // Reader
  '${AZURE_READ_ROLES['Cost Management Reader']}' // Cost Management Reader
  '${AZURE_READ_ROLES['Monitoring Reader']}' // Monitoring Reader
]

resource readAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = [for roleId in subscriptionRoles: {
  name: guid(subscription().id, platformPrincipalId, roleId)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roleId)
    principalId: platformPrincipalId
    principalType: 'ServicePrincipal'
  }
}]

resource exportGroup 'Microsoft.Resources/resourceGroups@2024-03-01' = {
  name: exportResourceGroup
  location: location
}

module exportStorage 'cloudopt-export-storage.bicep' = {
  name: 'cloudopt-export-storage'
  scope: exportGroup
  params: {
    location: location
    platformPrincipalId: platformPrincipalId
  }
}
`;
}

function storageBicep(c: AzureConnectionConfig): string {
  return `// Storage for the Cost Management FOCUS export; CloudOpt gets Storage Blob Data Reader only.
param location string
param platformPrincipalId string

resource account 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: '${c.storageAccount}'
  location: location
  kind: 'StorageV2'
  sku: { name: 'Standard_LRS' }
  properties: {
    allowBlobPublicAccess: false
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
  }
}

resource blobService 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: account
  name: 'default'
}

resource exportContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobService
  name: '${c.container}'
  properties: { publicAccess: 'None' }
}

resource readExports 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(account.id, platformPrincipalId, '${AZURE_READ_ROLES['Storage Blob Data Reader']}')
  scope: account
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '${AZURE_READ_ROLES['Storage Blob Data Reader']}') // Storage Blob Data Reader
    principalId: platformPrincipalId
    principalType: 'ServicePrincipal'
  }
}
`;
}

export function azureOnboarding(
  config: AzureConnectionConfig,
  platform: PlatformIdentity,
): Onboarding {
  const c = azureConnectionConfigSchema.parse(config);
  const clientId = platform.azureAppClientId ?? PLACEHOLDER.azure;
  return {
    provider: 'azure',
    launchUrl: null,
    warning: platform.azureAppClientId ? null : DEV_WARNING,
    steps: [
      `A Global Administrator of Entra tenant ${c.directoryTenantId} grants consent to the CloudOpt app: ` +
        `https://login.microsoftonline.com/${c.directoryTenantId}/adminconsent?client_id=${clientId}`,
      `Find the CloudOpt service principal's object ID: az ad sp show --id ${clientId} --query id -o tsv`,
      `Deploy the Bicep files to subscription ${c.subscriptionId}: az deployment sub create ` +
        `--subscription ${c.subscriptionId} --location ${c.location} --template-file cloudopt-azure.bicep ` +
        '--parameters platformPrincipalId=<object ID from the previous step>',
      `In Cost Management → Exports, with subscription ${c.subscriptionId} as the scope, create a daily ` +
        '"Cost and usage details (FOCUS)" export (file type CSV, compression Gzip) to storage ' +
        `account ${c.storageAccount}, container ${c.container}, directory ${c.exportDirectory}.`,
      'When the first export has run, use "Sync now".',
    ],
    artifacts: [
      {
        kind: 'bicep',
        filename: 'cloudopt-azure.bicep',
        description:
          'Read-only role assignments and the export resource group (subscription scope)',
        content: mainBicep(c),
      },
      {
        kind: 'bicep',
        filename: 'cloudopt-export-storage.bicep',
        description: 'Storage account and container for the FOCUS export (module)',
        content: storageBicep(c),
      },
    ],
  };
}
