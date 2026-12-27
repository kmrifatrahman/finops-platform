import { Readable } from 'node:stream';
import { ContainerClient } from '@azure/storage-blob';
import { type AzureConnectionConfig, azureConnectionConfigSchema } from '@finops/contracts';
import { z } from 'zod';
import {
  type BillingFile,
  BillingSourceError,
  MAX_BILLING_FILE_BYTES,
  type SourceConnection,
} from '../billing/types.js';
import { azureCustomerCredential } from './credentials.js';
import { compressionOf, safeFileName } from './files.js';

export interface AzureBlob {
  name: string;
  modified: number;
}

/** The container calls the reader makes (azureContainer in production, a fake in unit tests). */
export interface AzureContainer {
  list(prefix: string): AsyncIterable<AzureBlob>;
  download(name: string): Promise<{ body: Readable; contentLength: number }>;
}

export interface AzureAccess {
  container: AzureContainer;
  /** Signs in to the customer's directory; called first to report consent problems. */
  signIn: () => Promise<unknown>;
}

/** Read-only view of a container; it has no way to write or delete. */
export function azureContainer(client: ContainerClient): AzureContainer {
  return {
    async *list(prefix) {
      for await (const blob of client.listBlobsFlat({ prefix })) {
        yield { name: blob.name, modified: blob.properties.lastModified.getTime() };
      }
    },
    async download(name) {
      const out = await client.getBlobClient(name).download();
      const body = out.readableStreamBody;
      if (!(body instanceof Readable)) throw new Error(`Azure returned no body for ${name}`);
      return { body, contentLength: out.contentLength ?? 0 };
    },
  };
}

/** Production access: the platform app, signed in to the customer's directory without a secret. */
export function azureAccess(platformClientId?: string) {
  return (_connection: SourceConnection, config: AzureConnectionConfig): AzureAccess => {
    const credential = azureCustomerCredential({
      directoryTenantId: config.directoryTenantId,
      platformClientId,
    });
    const url = `https://${config.storageAccount}.blob.core.windows.net/${config.container}`;
    return {
      container: azureContainer(new ContainerClient(url, credential)),
      signIn: () => credential.getToken('https://storage.azure.com/.default'),
    };
  };
}

// Only the fields we use. Anything else in the manifest is ignored.
const manifestSchema = z.object({
  exportConfig: z.object({ resourceId: z.string(), type: z.string().optional() }),
  deliveryConfig: z.object({ compressionMode: z.string().nullish() }).optional(),
  runInfo: z.object({ submittedTime: z.string(), endDate: z.string() }),
  blobs: z.array(z.object({ blobName: z.string() })).max(10_000),
});
type Manifest = z.infer<typeof manifestSchema>;

const MAX_BLOBS_SCANNED = 100_000;
const MAX_MANIFEST_BYTES = 10_000_000;

/** Turns Azure errors into messages that name what the customer has to fix; others pass through. */
export function azureSourceError(
  error: unknown,
  step: 'sign-in' | 'list' | 'read',
  config: AzureConnectionConfig,
): unknown {
  if (!(error instanceof Error)) return error;
  const fix = (message: string) => new BillingSourceError(message, { cause: error });
  if (step === 'sign-in') {
    if (/AADSTS(90002|900023)\b/.test(error.message)) {
      return fix(
        `The Entra directory ${config.directoryTenantId} does not exist. Check the connection's directory (tenant) ID.`,
      );
    }
    // App or its service principal unknown in the directory, or consent not given.
    if (/AADSTS(700016|7000229|65001|500011)\b/.test(error.message)) {
      return fix(
        `CloudOpt has no access to the Entra directory ${config.directoryTenantId}. A Global Administrator must grant admin consent to the CloudOpt app (first step of this connection's setup page).`,
      );
    }
    return error;
  }
  const raw = (error as { code?: unknown }).code;
  const code = typeof raw === 'string' ? raw : '';
  const account = `storage account ${config.storageAccount}`;
  if (code === 'ContainerNotFound') {
    return fix(`The container ${config.container} does not exist in ${account}.`);
  }
  if (code === 'ENOTFOUND') {
    return fix(`The ${account} could not be found. Check the connection's storage account name.`);
  }
  if (code === 'AuthorizationPermissionMismatch') {
    return fix(
      `CloudOpt cannot ${step === 'read' ? 'read files in' : 'list'} ${account} (missing role Storage Blob Data Reader). Redeploy the CloudOpt Bicep template for this connection; new roles can take a few minutes to work.`,
    );
  }
  if (code === 'AuthorizationFailure') {
    return fix(
      `The ${account} refused CloudOpt. Check that its network settings (firewall) allow access and that CloudOpt has the role Storage Blob Data Reader.`,
    );
  }
  return error;
}

/**
 * Reads Cost Management FOCUS exports (CSV, gzip or plain) from the customer's container. Every
 * run writes {directory}/{export}/{YYYYMMDD-YYYYMMDD}/{run id}/ with its data files and a
 * manifest.json; each run holds the whole month so far, so exactly one run per month is read.
 */
export function createAzureBillingReader(
  access: (
    connection: SourceConnection,
    config: AzureConnectionConfig,
  ) => AzureAccess = azureAccess(),
) {
  return {
    async listFiles(
      connection: SourceConnection,
      billingPeriodStart: string,
    ): Promise<BillingFile[]> {
      const config = azureConnectionConfigSchema.parse(connection.config);
      const { container, signIn } = access(connection, config);
      try {
        await signIn();
      } catch (error) {
        throw azureSourceError(error, 'sign-in', config);
      }
      const prefix = `${config.exportDirectory}/`;
      const where = `${config.storageAccount}/${config.container}/${prefix}`;
      const blobs = await listAll(container, prefix, where, config);

      const runs: { manifest: Manifest; lastDay: string; submitted: number }[] = [];
      for (const name of newestManifests(blobs, prefix, billingPeriodStart)) {
        const manifest = parseManifest(await readText(container, config, name), name, where);
        // Other cost exports (e.g. actual cost) may share the directory; they are not FOCUS files.
        if (manifest.exportConfig.type && !/focus/i.test(manifest.exportConfig.type)) continue;
        runs.push({
          manifest,
          lastDay: lastDayCovered(manifest.runInfo.endDate, billingPeriodStart),
          submitted: Date.parse(manifest.runInfo.submittedTime) || 0,
        });
      }
      if (runs.length === 0) return []; // nothing delivered for this month (yet)

      const scope = `/subscriptions/${config.subscriptionId}`.toLowerCase();
      const own = runs.filter((r) => exportScope(r.manifest) === scope);
      if (own.length === 0) {
        throw new BillingSourceError(
          `The cost export in ${where} does not cover subscription ${config.subscriptionId}. Create the export on that subscription in Cost Management.`,
        );
      }
      // Month-to-date and last-month exports both deliver the month: take the run that reaches
      // furthest into it, then the latest. Never add runs up, that would count costs twice.
      own.sort((a, b) => b.lastDay.localeCompare(a.lastDay) || b.submitted - a.submitted);
      const manifest = own[0]?.manifest;
      if (!manifest) return [];

      const used = new Set<string>();
      return manifest.blobs.map(({ blobName }) => {
        // Only files inside the connection's own directory are read, whatever a manifest says.
        if (!blobName.startsWith(prefix) || blobName.split('/').includes('..')) {
          throw new BillingSourceError(
            `The export manifest in ${where} points outside the export location.`,
          );
        }
        // Still being written, or just replaced by a newer run: retried, not the customer's problem.
        if (!blobs.has(blobName))
          throw new Error(`Export file ${blobName} is listed in its manifest but missing`);
        const zipped =
          compressionOf(blobName, where) === 'gzip' ||
          manifest.deliveryConfig?.compressionMode?.toLowerCase() === 'gzip';
        return {
          name: safeFileName(blobName, used),
          format: 'focus-csv' as const,
          compression: zipped ? ('gzip' as const) : ('none' as const),
          open: () => openBlob(container, config, blobName),
        };
      });
    },
  };
}

async function listAll(
  container: AzureContainer,
  prefix: string,
  where: string,
  config: AzureConnectionConfig,
): Promise<Map<string, AzureBlob>> {
  const blobs = new Map<string, AzureBlob>();
  try {
    for await (const blob of container.list(prefix)) {
      blobs.set(blob.name, blob);
      if (blobs.size > MAX_BLOBS_SCANNED) {
        throw new BillingSourceError(
          `There are too many files in ${where}. Turn on file overwrite for the cost export, or remove old export runs.`,
        );
      }
    }
  } catch (error) {
    throw azureSourceError(error, 'list', config);
  }
  return blobs;
}

/** The newest manifest per export and date range, for ranges that start the month and stay in it. */
function newestManifests(blobs: Map<string, AzureBlob>, prefix: string, period: string): string[] {
  const month = period.slice(0, 7).replace('-', '');
  // {export}/{YYYYMM01-YYYYMMDD}/{run id}/manifest.json
  const path = new RegExp(`^([^/]+/${month}01-${month}\\d{2})/(?:[^/]+/)?manifest\\.json$`);
  const newest = new Map<string, AzureBlob>();
  for (const blob of blobs.values()) {
    const range = path.exec(blob.name.slice(prefix.length))?.[1];
    if (!range) continue;
    const current = newest.get(range);
    if (!current || blob.modified > current.modified) newest.set(range, blob);
  }
  return [...newest.values()].map((b) => b.name);
}

/** The run's end day, at most the month's last day (some ranges end on the first of the next). */
function lastDayCovered(endDate: string, period: string): string {
  const [year = 0, month = 1] = period.split('-').map(Number);
  const monthEnd = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  const day = endDate.slice(0, 10);
  return day < monthEnd ? day : monthEnd;
}

/** What an export covers, e.g. `/subscriptions/{id}`, from its resource ID. */
function exportScope(manifest: Manifest): string {
  const id = manifest.exportConfig.resourceId.trim().toLowerCase();
  const end = id.lastIndexOf('/providers/microsoft.costmanagement/exports/');
  return `/${(end < 0 ? id : id.slice(0, end)).replace(/^\/+|\/+$/g, '')}`;
}

function parseManifest(text: string, name: string, where: string): Manifest {
  let json: unknown;
  try {
    json = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    json = undefined;
  }
  const parsed = manifestSchema.safeParse(json);
  if (!parsed.success) {
    throw new BillingSourceError(`The export manifest ${name} in ${where} could not be read.`);
  }
  return parsed.data;
}

async function openBlob(
  container: AzureContainer,
  config: AzureConnectionConfig,
  name: string,
): Promise<Readable> {
  let out: Awaited<ReturnType<AzureContainer['download']>>;
  try {
    out = await container.download(name);
  } catch (error) {
    throw azureSourceError(error, 'read', config);
  }
  if (out.contentLength > MAX_BILLING_FILE_BYTES) {
    out.body.destroy();
    throw new BillingSourceError(
      `The export file ${name.split('/').pop() ?? name} is larger than CloudOpt accepts (5 GB).`,
    );
  }
  return out.body;
}

async function readText(
  container: AzureContainer,
  config: AzureConnectionConfig,
  name: string,
): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of await openBlob(container, config, name)) {
    const bytes = Buffer.from(chunk as Buffer);
    size += bytes.length;
    if (size > MAX_MANIFEST_BYTES) {
      throw new BillingSourceError(`The export manifest ${name} is too large.`);
    }
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString('utf8');
}
