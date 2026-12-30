import { Readable } from 'node:stream';
import { gunzipSync, gzipSync } from 'node:zlib';
import { type GetObjectCommand, type ListObjectsV2Command } from '@aws-sdk/client-s3';
import { describe, expect, it, vi } from 'vitest';
import { BillingSourceError, type SourceConnection } from '../billing/types.js';
import {
  type AwsAccess,
  awsLoginError,
  checkLoginAccount,
  createAwsBillingReader,
  type S3Like,
} from './aws-reader.js';

const connection: SourceConnection = {
  id: 'c0000000-0000-4000-8000-0000000000a1',
  tenantId: 'a0000000-0000-4000-8000-00000000000a',
  provider: 'aws',
  config: { accountId: '111122223333', exportBucket: 'acme-cur', exportPrefix: 'cloudopt/focus' },
  externalId: 'ext-123',
};

type Objects = Record<string, { body: string | Buffer; modified?: string }>;

/** An S3 bucket in memory: ListObjectsV2 (2 keys per page, to exercise paging) and GetObject. */
function fakeS3(objects: Objects, fail?: { on: 'list' | 'get'; name: string }): S3Like {
  const error = (name: string) => Object.assign(new Error(name), { name });
  const send = vi.fn((command: ListObjectsV2Command | GetObjectCommand) => {
    const input = command.input as { Prefix?: string; ContinuationToken?: string; Key?: string };
    if ('Key' in input && input.Key) {
      if (fail?.on === 'get') return Promise.reject(error(fail.name));
      const object = objects[input.Key];
      if (!object) return Promise.reject(error('NoSuchKey'));
      const body = Buffer.from(object.body);
      return Promise.resolve({
        Body: Readable.from([body]),
        ContentLength: body.length,
        $metadata: {},
      });
    }
    if (fail?.on === 'list') return Promise.reject(error(fail.name));
    const keys = Object.keys(objects)
      .filter((k) => k.startsWith(input.Prefix ?? ''))
      .sort();
    const start = Number(input.ContinuationToken ?? 0);
    const page = keys.slice(start, start + 2);
    const more = start + 2 < keys.length;
    return Promise.resolve({
      Contents: page.map((Key) => ({ Key, LastModified: new Date(objects[Key]?.modified ?? 0) })),
      KeyCount: page.length,
      IsTruncated: more,
      NextContinuationToken: more ? String(start + 2) : undefined,
      $metadata: {},
    });
  });
  return { send } as unknown as S3Like;
}

const reader = (s3: S3Like, credentials: AwsAccess['credentials'] = () => Promise.resolve({})) =>
  createAwsBillingReader(() => ({ s3, credentials }));

const base = 'cloudopt/focus/focus-export';
const manifest = (files: string[]) =>
  JSON.stringify({ dataFiles: files.map((f) => `s3://acme-cur/${base}/data/${f}`) });
const gz = (text: string) => gzipSync(text);

const bytes = async (stream: Readable) => {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks);
};

describe('AWS billing reader', () => {
  it("reads exactly the files the month's newest manifest lists", async () => {
    const s3 = fakeS3({
      [`${base}/metadata/BILLING_PERIOD=2026-11/focus-export-Manifest.json`]: {
        body: manifest([
          'BILLING_PERIOD=2026-11/focus-export-00001.csv.gz',
          'BILLING_PERIOD=2026-11/focus-export-00002.csv.gz',
        ]),
        modified: '2026-12-02',
      },
      [`${base}/data/BILLING_PERIOD=2026-11/focus-export-00001.csv.gz`]: { body: gz('a\n1\n') },
      [`${base}/data/BILLING_PERIOD=2026-11/focus-export-00002.csv.gz`]: { body: gz('a\n2\n') },
      [`${base}/data/BILLING_PERIOD=2026-11/old-00009.csv.gz`]: { body: gz('a\nstale\n') },
      [`${base}/metadata/BILLING_PERIOD=2026-10/focus-export-Manifest.json`]: {
        body: manifest([]),
      },
    });
    const files = await reader(s3).listFiles(connection, '2026-11-01');
    expect(files.map((f) => [f.name, f.format, f.compression])).toEqual([
      ['focus-export-00001.csv.gz', 'focus-csv', 'gzip'],
      ['focus-export-00002.csv.gz', 'focus-csv', 'gzip'],
    ]);
    const [first] = files;
    if (!first) throw new Error('no file');
    // Delivered bytes unchanged (still gzipped), so the raw copy is exactly what AWS wrote.
    expect(gunzipSync(await bytes(await first.open())).toString()).toBe('a\n1\n');
  });

  it('uses the newest manifest when an export was rerun (versioned exports)', async () => {
    const s3 = fakeS3({
      [`${base}/metadata/BILLING_PERIOD=2026-11/run-1/focus-export-Manifest.json`]: {
        body: manifest(['BILLING_PERIOD=2026-11/run-1/part-1.csv.gz']),
        modified: '2026-12-01',
      },
      [`${base}/metadata/BILLING_PERIOD=2026-11/run-2/focus-export-Manifest.json`]: {
        body: manifest(['BILLING_PERIOD=2026-11/run-2/part-1.csv.gz']),
        modified: '2026-12-03',
      },
    });
    const files = await reader(s3).listFiles(connection, '2026-11-01');
    expect(files).toHaveLength(1);
    const send = vi.mocked(s3.send);
    const gets = send.mock.calls.map(([c]) => (c.input as { Key?: string }).Key).filter(Boolean);
    expect(gets).toEqual([
      `${base}/metadata/BILLING_PERIOD=2026-11/run-2/focus-export-Manifest.json`,
    ]);
  });

  it('returns no files for a month that has not been delivered yet', async () => {
    expect(await reader(fakeS3({})).listFiles(connection, '2026-12-01')).toEqual([]);
  });

  it('refuses two exports in one place (their costs would be counted twice)', async () => {
    const s3 = fakeS3({
      [`cloudopt/focus/a/metadata/BILLING_PERIOD=2026-11/a-Manifest.json`]: { body: manifest([]) },
      [`cloudopt/focus/b/metadata/BILLING_PERIOD=2026-11/b-Manifest.json`]: { body: manifest([]) },
    });
    await expect(reader(s3).listFiles(connection, '2026-11-01')).rejects.toThrow(
      /Several cost exports \(a, b\)/,
    );
  });

  it('never reads files outside the export location, whatever the manifest says', async () => {
    for (const uri of [
      's3://other-bucket/cloudopt/focus/x.csv.gz',
      's3://acme-cur/elsewhere/x.csv.gz',
      's3://acme-cur/cloudopt/focus/../x.csv.gz',
    ]) {
      const s3 = fakeS3({
        [`${base}/metadata/BILLING_PERIOD=2026-11/focus-export-Manifest.json`]: {
          body: JSON.stringify({ dataFiles: [uri] }),
        },
      });
      await expect(reader(s3).listFiles(connection, '2026-11-01')).rejects.toThrow(
        /points outside/,
      );
    }
  });

  it('asks for CSV when the export is Parquet', async () => {
    const s3 = fakeS3({
      [`${base}/metadata/BILLING_PERIOD=2026-11/focus-export-Manifest.json`]: {
        body: manifest(['BILLING_PERIOD=2026-11/focus-export-00001.snappy.parquet']),
      },
    });
    await expect(reader(s3).listFiles(connection, '2026-11-01')).rejects.toThrow(/Parquet format/);
  });

  describe('older Cost and Usage Reports', () => {
    const report = 'cloudopt/focus/hourly';
    const month = `${report}/20261101-20261201`;
    const part = `${month}/20261202T035502Z/hourly-00001.csv.gz`;
    const curManifest = (keys: string[], bucket = 'acme-cur') =>
      JSON.stringify({ bucket, contentType: 'text/csv', reportKeys: keys });

    it('reads the current version of the month from the top-level manifest', async () => {
      const s3 = fakeS3({
        [`${month}/hourly-Manifest.json`]: { body: curManifest([part]) },
        [`${month}/20261201T033512Z/hourly-Manifest.json`]: { body: curManifest(['old']) },
        [`${month}/20261201T033512Z/hourly-00001.csv.gz`]: { body: gz('old') },
        [part]: { body: gz('a\n1\n') },
        [`${report}/20261201-20270101/hourly-Manifest.json`]: { body: curManifest(['other']) },
      });
      const files = await reader(s3).listFiles(connection, '2026-11-01');
      expect(files.map((f) => [f.name, f.format, f.compression])).toEqual([
        ['hourly-00001.csv.gz', 'aws-cur-csv', 'gzip'],
      ]);
    });

    it('finds December, whose report month ends in the next year', async () => {
      const december = `${report}/20261201-20270101`;
      const s3 = fakeS3({
        [`${december}/hourly-Manifest.json`]: { body: curManifest([`${december}/x/a.csv.gz`]) },
      });
      expect(await reader(s3).listFiles(connection, '2026-12-01')).toHaveLength(1);
    });

    it('prefers a FOCUS export, so the same costs are never read twice', async () => {
      const s3 = fakeS3({
        [`${month}/hourly-Manifest.json`]: { body: curManifest([part]) },
        [`${base}/metadata/BILLING_PERIOD=2026-11/focus-export-Manifest.json`]: {
          body: manifest(['BILLING_PERIOD=2026-11/focus-export-00001.csv.gz']),
        },
      });
      const files = await reader(s3).listFiles(connection, '2026-11-01');
      expect(files.map((f) => f.format)).toEqual(['focus-csv']);
    });

    it('refuses two reports, other buckets, Parquet and broken manifests', async () => {
      const at = (body: string) => fakeS3({ [`${month}/hourly-Manifest.json`]: { body } });
      const read = (s3: S3Like) => reader(s3).listFiles(connection, '2026-11-01');
      await expect(
        read(
          fakeS3({
            [`${month}/hourly-Manifest.json`]: { body: curManifest([part]) },
            'cloudopt/focus/daily/20261101-20261201/daily-Manifest.json': { body: curManifest([]) },
          }),
        ),
      ).rejects.toThrow(/Several cost exports/);
      await expect(read(at(curManifest([part], 'other')))).rejects.toThrow(/points outside/);
      await expect(read(at(curManifest(['elsewhere/a.csv.gz'])))).rejects.toThrow(/points outside/);
      await expect(read(at(curManifest([`${month}/a.snappy.parquet`])))).rejects.toThrow(/Parquet/);
      await expect(read(at('not json'))).rejects.toThrow(/could not be read/);
    });
  });

  describe("a developer's own login", () => {
    const config = { accountId: '111122223333' } as Parameters<typeof checkLoginAccount>[1];
    it("must belong to the connection's account", () => {
      expect(() => {
        checkLoginAccount('111122223333', config);
      }).not.toThrow();
      expect(() => {
        checkLoginAccount('999999999999', config);
      }).toThrow(/does not belong to account 111122223333/);
    });

    it('asks to sign in again when it is missing or expired; other failures pass through', () => {
      const named = (name: string) => Object.assign(new Error(name), { name });
      for (const name of ['CredentialsProviderError', 'ExpiredToken', 'InvalidClientTokenId'])
        expect(awsLoginError(named(name))).toBeInstanceOf(BillingSourceError);
      expect(awsLoginError(named('TimeoutError'))).not.toBeInstanceOf(BillingSourceError);
    });
  });

  describe('names what the customer has to fix', () => {
    const cases: [string, Parameters<typeof fakeS3>[1] | 'role', RegExp][] = [
      [
        'role not assumable',
        'role',
        /cannot take on the role arn:aws:iam::111122223333:role\/CloudOptReadOnly/,
      ],
      ['no list permission', { on: 'list', name: 'AccessDenied' }, /missing s3:ListBucket/],
      ['bucket missing', { on: 'list', name: 'NoSuchBucket' }, /s3:\/\/acme-cur does not exist/],
      ['wrong region', { on: 'list', name: 'PermanentRedirect' }, /not in us-east-1/],
      ['no read permission', { on: 'get', name: 'AccessDenied' }, /missing s3:GetObject/],
    ];
    for (const [label, fail, message] of cases) {
      it(label, async () => {
        const objects = {
          [`${base}/metadata/BILLING_PERIOD=2026-11/focus-export-Manifest.json`]: {
            body: manifest([]),
          },
        };
        const r =
          fail === 'role'
            ? reader(fakeS3(objects), () =>
                Promise.reject(Object.assign(new Error('denied'), { name: 'AccessDenied' })),
              )
            : reader(fakeS3(objects, fail));
        const error = await r.listFiles(connection, '2026-11-01').catch((e: unknown) => e);
        expect(error).toBeInstanceOf(BillingSourceError);
        expect((error as BillingSourceError).userMessage).toMatch(message);
      });
    }
  });

  it('lets other failures through unchanged, so they are retried as our own problem', async () => {
    const s3 = fakeS3({}, { on: 'list', name: 'InternalError' });
    const error = await reader(s3)
      .listFiles(connection, '2026-11-01')
      .catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(BillingSourceError);
  });
});
