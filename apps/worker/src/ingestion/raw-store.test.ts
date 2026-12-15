import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LocalDiskRawStore, rawKeyPath, type RawKey } from './raw-store.js';

const key: RawKey = {
  tenantId: 'a0000000-0000-4000-8000-00000000000a',
  connectionId: 'c0000000-0000-4000-8000-0000000000a1',
  billingPeriodStart: '2026-11-01',
  loadId: 'd0000000-0000-4000-8000-000000000001',
  fileName: 'sample-aws-2026-11.csv',
};

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'raw-store-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const text = async (stream: Readable) => {
  let out = '';
  for await (const chunk of stream) out += String(chunk);
  return out;
};

describe('LocalDiskRawStore', () => {
  it('stores a file under tenant/connection/month/load and reads it back', async () => {
    const store = new LocalDiskRawStore(dir);
    await store.put(key, Readable.from(['a,b\n1,2\n']));
    expect(await text(store.open(key))).toBe('a,b\n1,2\n');
    const path = join(dir, ...rawKeyPath(key));
    expect(await readFile(path, 'utf8')).toBe('a,b\n1,2\n');
    expect(rawKeyPath(key).slice(0, 5)).toEqual([
      'tenants',
      key.tenantId,
      'connections',
      key.connectionId,
      '2026-11',
    ]);
  });

  it('leaves no partial file behind when the download fails', async () => {
    const store = new LocalDiskRawStore(dir);
    const failing = new Readable({
      read() {
        this.destroy(new Error('connection reset'));
      },
    });
    await expect(store.put(key, failing)).rejects.toThrow('connection reset');
    const folder = join(dir, ...rawKeyPath(key).slice(0, -1));
    expect(await readdir(folder)).toEqual([]);
  });

  it.each(['../escape.csv', 'a/b.csv', '..', '', '.hidden'])(
    'rejects unsafe file name %j',
    (fileName) => {
      expect(() => rawKeyPath({ ...key, fileName })).toThrow(/Invalid raw file key/);
    },
  );
});
