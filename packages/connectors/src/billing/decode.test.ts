import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { decodedBody } from './decode.js';
import { BillingSourceError } from './types.js';

const text = async (stream: Readable) => {
  let out = '';
  for await (const chunk of stream) out += String(chunk);
  return out;
};

describe('decodedBody', () => {
  it('passes plain files through and unzips gzipped ones', async () => {
    expect(await text(decodedBody(Readable.from(['a,b\n1,2\n']), 'none'))).toBe('a,b\n1,2\n');
    const zipped = gzipSync('a,b\n1,2\n');
    expect(await text(decodedBody(Readable.from([zipped]), 'gzip'))).toBe('a,b\n1,2\n');
  });

  it('stops a file that unzips to more than the limit (zip bomb)', async () => {
    const bomb = gzipSync(Buffer.alloc(1_000_000)); // ~1 KB that unzips to 1 MB
    expect(bomb.length).toBeLessThan(5_000);
    await expect(text(decodedBody(Readable.from([bomb]), 'gzip', 100_000))).rejects.toBeInstanceOf(
      BillingSourceError,
    );
  });

  it('reports a corrupt gzip file as an error', async () => {
    await expect(
      text(decodedBody(Readable.from([Buffer.from('not gzip')]), 'gzip')),
    ).rejects.toThrow();
  });
});
