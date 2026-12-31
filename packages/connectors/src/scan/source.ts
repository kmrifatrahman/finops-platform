import { DescribeRegionsCommand } from '@aws-sdk/client-ec2';
import { type AwsConnectionConfig, awsConnectionConfigSchema } from '@finops/contracts';
import {
  type Area,
  type AwsInventory,
  type BilledCosts,
  emptyAccount,
  emptyRegion,
  type InventoryGap,
  type RegionArea,
  type RegionInventory,
  sampleCosts,
  sampleInventory,
} from '@finops/recommendations';
import {
  awsAccess,
  awsErrorName,
  awsLoginAccess,
  awsLoginError,
  awsSourceError,
} from '../cloud/aws-reader.js';
import { type AwsTemporaryCredentials } from '../cloud/credentials.js';
import { BillingSourceError, type SourceConnection } from '../billing/types.js';
import { accountReaders } from './aws-account.js';
import { type AwsScanClients, awsScanClients } from './aws-clients.js';
import { regionReaders, SECOND_ROUND, trailReader } from './aws-region.js';
import { inPool } from './pool.js';

/** Where a scan's inventory comes from: the customer's AWS account, or an invented sample account. */
export interface InventorySource {
  readonly kind: 'sample' | 'cloud';
  read(connection: SourceConnection, now: Date): Promise<AwsInventory>;
  /** Costs that belong to the sample account; real scans use the customer's loaded bills. */
  readonly costs?: () => BilledCosts;
}

export function createSampleInventorySource(): InventorySource {
  return {
    kind: 'sample',
    read: (connection, now) =>
      Promise.resolve(
        sampleInventory(awsConnectionConfigSchema.parse(connection.config).accountId, now),
      ),
    costs: sampleCosts,
  };
}

const REGIONS_AT_ONCE = 4;
const EXPIRED = /ExpiredToken|RequestExpired|CredentialsProviderError|TokenRefreshRequired/;

/** Why something could not be read, in words for the customer. The AWS text stays in our logs. */
export function gapReason(error: unknown, area: Area): string {
  const name = awsErrorName(error);
  const text = error instanceof Error ? error.message : '';
  if (area === 'awsSuggestions' && /AccessDenied|Validation/.test(name) && /enroll/i.test(text)) {
    return 'Cost Optimization Hub is not switched on in this account. It is free to use.';
  }
  if (/AccessDenied|Unauthorized|Forbidden|AuthFailure/i.test(name)) {
    return 'CloudOpt has no permission to read this. Deploy the latest CloudOpt template for this connection.';
  }
  if (/OptInRequired|SubscriptionRequired|InvalidClientTokenId|UnrecognizedClient/i.test(name)) {
    return 'The service or region is not switched on in this account.';
  }
  return 'AWS did not answer. The next scan tries again.';
}

export interface ScanOptions {
  clients: AwsScanClients;
  accountId: string;
  homeRegion: string;
  now: Date;
  /** Gets every read that failed, for our own logs. */
  onError?: (area: Area, region: string | null, error: unknown) => void;
}

/** Reads the whole account. One unreadable area never stops the scan: it is recorded as a gap. */
export async function readAwsInventory(options: ScanOptions): Promise<AwsInventory> {
  const { clients, accountId, homeRegion, now } = options;
  const gaps: InventoryGap[] = [];
  const fail = (area: Area, region: string | null, error: unknown, partial = false) => {
    if (EXPIRED.test(awsErrorName(error))) throw error;
    options.onError?.(area, region, error);
    if (gaps.some((g) => g.area === area && g.region === region)) return;
    gaps.push({ area, region, reason: gapReason(error, area), ...(partial ? { partial } : {}) });
  };

  const { Regions } = await clients.ec2(homeRegion).send(new DescribeRegionsCommand({}));
  const names = (Regions ?? []).flatMap((r) => r.RegionName ?? []);
  if (names.length === 0) throw new Error('AWS listed no regions');

  const hasTrail = trailReader(clients);
  const readRegion = async (region: string): Promise<RegionInventory> => {
    const data = emptyRegion();
    const readers = regionReaders(clients, region, now, hasTrail);
    const read = async (area: RegionArea) => {
      try {
        Object.assign(data, { [area]: await readers[area](data) });
      } catch (error) {
        fail(area, region, error);
      }
    };
    const areas = Object.keys(readers) as RegionArea[];
    await Promise.all(areas.filter((a) => !SECOND_ROUND.has(a)).map(read));
    for (const area of areas.filter((a) => SECOND_ROUND.has(a))) await read(area);
    return data;
  };

  const account = emptyAccount();
  const readers = accountReaders(clients, accountId, homeRegion, now);
  const readAccount = async (area: keyof typeof account) => {
    try {
      const value = await readers[area]((error) => {
        fail(area, null, error, true);
      });
      Object.assign(account, { [area]: value });
    } catch (error) {
      fail(area, null, error);
    }
  };

  const [regions] = await Promise.all([
    inPool(names, REGIONS_AT_ONCE, readRegion),
    ...(Object.keys(readers) as (keyof typeof account)[]).map(readAccount),
  ]);
  return {
    accountId,
    takenAt: now.toISOString(),
    regions: Object.fromEntries(names.map((n, i) => [n, regions[i] ?? emptyRegion()])),
    account,
    gaps,
  };
}

export function createCloudInventorySource(options: {
  awsAccessMode: 'role' | 'login';
  onError?: ScanOptions['onError'];
}): InventorySource {
  const login = options.awsAccessMode === 'login';
  return {
    kind: 'cloud',
    async read(connection, now) {
      const config: AwsConnectionConfig = awsConnectionConfigSchema.parse(connection.config);
      const { credentials } = (login ? awsLoginAccess : awsAccess)(connection, config);
      try {
        await credentials(); // also checks that a login belongs to the connection's account
      } catch (error) {
        throw awsSourceError(error, 'assume-role', config);
      }
      const clients = awsScanClients(
        login ? undefined : (credentials as () => Promise<AwsTemporaryCredentials>),
      );
      try {
        return await readAwsInventory({
          clients,
          accountId: config.accountId,
          homeRegion: 'us-east-1',
          now,
          ...(options.onError ? { onError: options.onError } : {}),
        });
      } catch (error) {
        if (/AccessDenied|Unauthorized/.test(awsErrorName(error))) {
          throw new BillingSourceError(
            'CloudOpt may read your bills but not your resource settings yet. Deploy the latest CloudOpt template for this connection, then scan again.',
            { cause: error },
          );
        }
        throw login ? awsLoginError(error) : error;
      } finally {
        clients.destroy();
      }
    },
  };
}
