import { createServer, type Server } from 'node:http';
import { type AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { gunzipSync, gzipSync } from 'node:zlib';
import { AnonymousCredential, ContainerClient } from '@azure/storage-blob';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type BillingFile,
  BillingSourceError,
  MAX_BILLING_FILE_BYTES,
  type SourceConnection,
} from '../billing/types.js';
import { type AzureContainer, azureContainer, createAzureBillingReader } from './azure-reader.js';

const SUBSCRIPTION = '22222222-3333-4444-8555-666666666666';
const DIRECTORY = '6f0c1b9e-3c2a-4d7e-9a51-2b8f3c4d5e6f';
const connection: SourceConnection = {
  id: 'c0000000-0000-4000-8000-0000000000a2',
  tenantId: 'a0000000-0000-4000-8000-00000000000a',
  provider: 'azure',
  config: {
    directoryTenantId: DIRECTORY,
    subscriptionId: SUBSCRIPTION,
    storageAccount: 'acmeexports',
    container: 'cost',
    exportDirectory: 'focus',
  },
  externalId: null,
};

interface FakeBlob {
  body: string | Buffer;
  modified?: string;
  encoded?: boolean;
  size?: number;
}
type Blobs = Record<string, FakeBlob>;

const azureError = (code: string) => Object.assign(new Error(code), { name: 'RestError', code });

/** A blob container in memory. */
function fakeContainer(blobs: Blobs, fail?: { on: 'list' | 'read'; code: string }) {
  return {
    async *list(prefix: string) {
      await Promise.resolve();
      if (fail?.on === 'list') throw azureError(fail.code);
      for (const [name, blob] of Object.entries(blobs)) {
        if (!name.startsWith(prefix)) continue;
        yield { name, modified: Date.parse(blob.modified ?? '2026-12-01') };
      }
    },
    download: vi.fn((name: string) => {
      const blob = blobs[name];
      if (fail?.on === 'read') return Promise.reject(azureError(fail.code));
      if (!blob) return Promise.reject(azureError('BlobNotFound'));
      const body = Buffer.from(blob.body);
      return Promise.resolve({
        body: Readable.from([body]),
        contentLength: blob.size ?? body.length,
      });
    }),
  } satisfies AzureContainer;
}

const list = (
  container: AzureContainer,
  month = '2026-11-01',
  signIn: () => Promise<unknown> = () => Promise.resolve({}),
) => createAzureBillingReader(() => ({ container, signIn })).listFiles(connection, month);

interface RunOptions {
  exportName?: string;
  range?: string;
  runId?: string;
  files?: string[];
  scope?: string;
  type?: string;
  compressionMode?: string;
  submittedTime?: string;
  endDate?: string;
  modified?: string;
}

/** One export run as Cost Management writes it: data files and a manifest in the run's folder. */
function run(o: RunOptions = {}): Blobs {
  const name = o.exportName ?? 'daily';
  const folder = `focus/${name}/${o.range ?? '20261101-20261130'}/${o.runId ?? 'run-1'}`;
  const files = o.files ?? ['part_0_0001.csv.gz'];
  const manifest = {
    manifestVersion: '2024-04-01',
    blobCount: files.length,
    exportConfig: {
      exportName: name,
      resourceId: `${o.scope ?? `/subscriptions/${SUBSCRIPTION}`}/providers/Microsoft.CostManagement/exports/${name}`,
      type: o.type ?? 'FocusCost',
    },
    deliveryConfig: { fileFormat: 'Csv', compressionMode: o.compressionMode ?? 'Gzip' },
    runInfo: {
      runId: o.runId ?? 'run-1',
      submittedTime: o.submittedTime ?? '2026-12-01T04:00:00.1234567Z',
      startDate: '2026-11-01T00:00:00',
      endDate: o.endDate ?? '2026-11-30T00:00:00Z',
    },
    blobs: files.map((f) => ({ blobName: `${folder}/${f}`, byteCount: 1 })),
  };
  const modified = o.modified ?? '2026-12-01';
  return {
    [`${folder}/manifest.json`]: { body: JSON.stringify(manifest), modified },
    ...Object.fromEntries(
      files.map((f) => [
        `${folder}/${f}`,
        { body: gzipSync(`a\n${o.runId ?? 'run-1'}\n`), modified },
      ]),
    ),
  };
}

const bytes = async (stream: Readable) => {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks);
};
const only = (files: BillingFile[]) => {
  expect(files).toHaveLength(1);
  const [file] = files;
  if (!file) throw new Error('no file');
  return file;
};
const unzipped = async (files: BillingFile[]) =>
  gunzipSync(await bytes(await only(files).open())).toString();
const failure = (promise: Promise<unknown>) => promise.catch((e: unknown) => e);

describe('Azure billing reader', () => {
  it("reads every file of the month's run, bytes as delivered", async () => {
    const files = await list(
      fakeContainer({
        ...run({ files: ['part_0_0001.csv.gz', 'part_1_0001.csv.gz'] }),
        ...run({ range: '20261001-20261031', runId: 'october' }),
      }),
    );
    expect(files.map((f) => [f.name, f.format, f.compression])).toEqual([
      ['part_0_0001.csv.gz', 'focus-csv', 'gzip'],
      ['part_1_0001.csv.gz', 'focus-csv', 'gzip'],
    ]);
    expect(await unzipped(files.slice(0, 1))).toBe('a\nrun-1\n');
  });

  it('reads only the newest run when the export keeps every run (no overwrite)', async () => {
    const container = fakeContainer({
      ...run({ runId: 'new', modified: '2026-12-03' }),
      ...run({ runId: 'old', modified: '2026-12-01' }),
    });
    expect(await unzipped(await list(container))).toBe('a\nnew\n');
    // Manifests of older runs are not even downloaded.
    expect(container.download).toHaveBeenCalledTimes(2);
  });

  it('counts a month once when month-to-date and last-month exports both deliver it', async () => {
    const files = await list(
      fakeContainer({
        ...run({ runId: 'mtd', submittedTime: '2026-12-01T04:00:00Z' }),
        ...run({
          exportName: 'last-month',
          runId: 'final',
          submittedTime: '2026-12-05T04:00:00Z',
        }),
      }),
    );
    expect(await unzipped(files)).toBe('a\nfinal\n');
  });

  it('does not let a later export of a few days replace the full month', async () => {
    const files = await list(
      fakeContainer({
        ...run({ runId: 'full' }),
        ...run({
          exportName: 'one-time',
          range: '20261101-20261110',
          runId: 'partial',
          endDate: '2026-11-10T00:00:00Z',
          submittedTime: '2026-12-20T04:00:00Z',
        }),
      }),
    );
    expect(await unzipped(files)).toBe('a\nfull\n');
  });

  it('treats a range ending on the first of the next month as the full month, not more', async () => {
    const files = await list(
      fakeContainer({
        ...run({ runId: 'older', endDate: '2026-12-01T00:00:00Z' }),
        ...run({ exportName: 'b', runId: 'newer', submittedTime: '2026-12-05T04:00:00Z' }),
      }),
    );
    expect(await unzipped(files)).toBe('a\nnewer\n');
  });

  it('ignores cost exports that are not FOCUS', async () => {
    const actual = run({
      exportName: 'actual',
      runId: 'actual',
      type: 'ActualCost',
      submittedTime: '2026-12-20T04:00:00Z',
    });
    expect(await list(fakeContainer(actual))).toEqual([]);
    expect(await unzipped(await list(fakeContainer({ ...actual, ...run() })))).toBe('a\nrun-1\n');
  });

  it("reads only exports of the connection's own subscription", async () => {
    const other = run({
      exportName: 'other',
      runId: 'other',
      scope: '/subscriptions/99999999-3333-4444-8555-666666666666',
      submittedTime: '2026-12-20T04:00:00Z',
    });
    const upperCase = run({ scope: `/subscriptions/${SUBSCRIPTION}`.toUpperCase() });
    expect(await unzipped(await list(fakeContainer({ ...other, ...upperCase })))).toBe(
      'a\nrun-1\n',
    );
    await expect(list(fakeContainer(other))).rejects.toThrow(/does not cover subscription 2222/);
  });

  it('returns no files for a month that has not been delivered yet', async () => {
    expect(await list(fakeContainer({}))).toEqual([]);
    expect(await list(fakeContainer(run()), '2026-12-01')).toEqual([]);
  });

  it('accepts plain CSV, and gzip that only the manifest mentions', async () => {
    const plain = await list(fakeContainer(run({ files: ['part0.csv'], compressionMode: 'None' })));
    expect(only(plain).compression).toBe('none');
    const zipped = await list(
      fakeContainer(run({ files: ['part0.csv'], compressionMode: 'gzip' })),
    );
    expect(only(zipped).compression).toBe('gzip');
  });

  it('asks for CSV when the export is Parquet', async () => {
    const parquet = run({ files: ['part0.snappy.parquet'], compressionMode: 'Snappy' });
    await expect(list(fakeContainer(parquet))).rejects.toThrow(/Parquet format/);
  });

  it('never reads files outside the export location, whatever the manifest says', async () => {
    const path = 'focus/daily/20261101-20261130/run-1/manifest.json';
    for (const blobName of ['elsewhere/x.csv.gz', 'focus/../x.csv.gz', 'focus-other/x.csv.gz']) {
      const blobs = run();
      const manifest = JSON.parse(String(blobs[path]?.body)) as { blobs: unknown[] };
      manifest.blobs = [{ blobName }];
      blobs[path] = { body: JSON.stringify(manifest) };
      await expect(list(fakeContainer(blobs))).rejects.toThrow(/points outside/);
    }
  });

  it('retries later when a listed file is not there (run still being written)', async () => {
    const blobs = Object.fromEntries(
      Object.entries(run()).filter(([name]) => name.endsWith('manifest.json')),
    );
    const error = await failure(list(fakeContainer(blobs)));
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(BillingSourceError);
  });

  it('reports a manifest it cannot read', async () => {
    for (const body of ['not json', '{"blobs":[]}']) {
      const blobs = { 'focus/daily/20261101-20261130/run-1/manifest.json': { body } };
      await expect(list(fakeContainer(blobs))).rejects.toThrow(/could not be read/);
    }
  });

  it('refuses a file over the size limit', async () => {
    const blobs = run();
    const path = 'focus/daily/20261101-20261130/run-1/part_0_0001.csv.gz';
    blobs[path] = { body: '', size: MAX_BILLING_FILE_BYTES + 1 };
    const file = only(await list(fakeContainer(blobs)));
    await expect(file.open()).rejects.toThrow(/larger than CloudOpt accepts/);
  });

  describe('names what the customer has to fix', () => {
    const cases: [string, { on: 'list' | 'read'; code: string }, RegExp][] = [
      [
        'no role',
        { on: 'list', code: 'AuthorizationPermissionMismatch' },
        /cannot list storage account acmeexports \(missing role Storage Blob Data Reader\)/,
      ],
      [
        'no role when reading',
        { on: 'read', code: 'AuthorizationPermissionMismatch' },
        /cannot read files in storage account acmeexports/,
      ],
      ['firewall', { on: 'list', code: 'AuthorizationFailure' }, /network settings/],
      ['container missing', { on: 'list', code: 'ContainerNotFound' }, /container cost does not/],
      ['account missing', { on: 'list', code: 'ENOTFOUND' }, /acmeexports could not be found/],
    ];
    it.each(cases)('%s', async (_label, fail, message) => {
      const error = await failure(list(fakeContainer(run(), fail)));
      expect(error).toBeInstanceOf(BillingSourceError);
      expect((error as BillingSourceError).userMessage).toMatch(message);
    });

    it.each([
      ['AADSTS700016: Application was not found in the directory', /grant admin consent/],
      ['AADSTS90002: Tenant not found', /directory 6f0c1b9e.* does not exist/],
    ])('sign-in: %s', async (text, message) => {
      const error = await failure(
        list(fakeContainer(run()), '2026-11-01', () => Promise.reject(new Error(text))),
      );
      expect(error).toBeInstanceOf(BillingSourceError);
      expect((error as BillingSourceError).userMessage).toMatch(message);
    });
  });

  it('lets other failures through unchanged, so they are retried as our own problem', async () => {
    const busy = await failure(list(fakeContainer({}, { on: 'list', code: 'ServerBusy' })));
    expect(busy).not.toBeInstanceOf(BillingSourceError);
    const noIdentity = new Error('ManagedIdentityCredential authentication unavailable');
    expect(
      await failure(list(fakeContainer({}), '2026-11-01', () => Promise.reject(noIdentity))),
    ).toBe(noIdentity);
  });
});

describe('with the real Azure SDK client, against a local HTTP server', () => {
  let server: Server | undefined;
  afterEach(() => {
    server?.closeAllConnections();
    server?.close();
  });

  async function serve(blobs: Blobs, listError?: string) {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      res.setHeader('x-ms-version', '2025-01-05');
      if (url.searchParams.get('comp') === 'list') {
        if (listError) {
          res.writeHead(403, { 'x-ms-error-code': listError, 'content-type': 'application/xml' });
          res.end(`<?xml version="1.0"?><Error><Code>${listError}</Code></Error>`);
          return;
        }
        const items = Object.entries(blobs).map(
          ([name, b]) =>
            `<Blob><Name>${name}</Name><Properties><Last-Modified>Tue, 01 Dec 2026 04:00:00 GMT</Last-Modified><Etag>x</Etag><Content-Length>${String(b.body.length)}</Content-Length><Content-Encoding>${b.encoded ? 'gzip' : ''}</Content-Encoding><BlobType>BlockBlob</BlobType></Properties></Blob>`,
        );
        res.writeHead(200, { 'content-type': 'application/xml' });
        res.end(
          `<?xml version="1.0"?><EnumerationResults ContainerName="cost"><Blobs>${items.join('')}</Blobs><NextMarker /></EnumerationResults>`,
        );
        return;
      }
      const blob = blobs[decodeURIComponent(url.pathname).replace(/^\/cost\//, '')];
      if (!blob) {
        res.writeHead(404, { 'x-ms-error-code': 'BlobNotFound' }).end();
        return;
      }
      res.writeHead(200, {
        'content-length': Buffer.byteLength(blob.body),
        etag: '"x"',
        ...(blob.encoded ? { 'content-encoding': 'gzip' } : {}),
      });
      res.end(blob.body);
    });
    await new Promise<void>((done) => server?.listen(0, '127.0.0.1', done));
    const { port } = server.address() as AddressInfo;
    return azureContainer(
      new ContainerClient(`http://127.0.0.1:${String(port)}/cost`, new AnonymousCredential()),
    );
  }

  it('lists and downloads a gzipped export unchanged', async () => {
    const files = await list(await serve(run()));
    expect(only(files).compression).toBe('gzip');
    expect(await unzipped(files)).toBe('a\nrun-1\n');
  });

  it('gets files stored with Content-Encoding: gzip still zipped (the SDK does not unzip them)', async () => {
    const blobs = run();
    for (const [name, blob] of Object.entries(blobs)) {
      if (name.endsWith('.gz')) blob.encoded = true;
    }
    const file = only(await list(await serve(blobs)));
    expect(file.compression).toBe('gzip');
    expect(gunzipSync(await bytes(await file.open())).toString()).toBe('a\nrun-1\n');
  });

  it('recognises the error code of a refused request', async () => {
    const container = await serve({}, 'AuthorizationPermissionMismatch');
    await expect(list(container)).rejects.toThrow(/missing role Storage Blob Data Reader/);
  });
});
