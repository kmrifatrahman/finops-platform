import { type Readable, Transform, type TransformCallback } from 'node:stream';
import { pipeline } from 'node:stream';
import { createGunzip } from 'node:zlib';
import { BillingSourceError, MAX_UNZIPPED_BILLING_FILE_BYTES } from './types.js';

/** Fails the stream once more than `maxBytes` have passed through. */
export function byteLimit(maxBytes: number, message: string): Transform {
  let seen = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback: TransformCallback) {
      seen += chunk.length;
      if (seen > maxBytes) callback(new BillingSourceError(message));
      else callback(null, chunk);
    },
  });
}

/**
 * The plain CSV of a stored billing file: unzipped if needed, and never more than the limit, so a
 * hostile or runaway file (e.g. a "zip bomb") cannot fill the disk or the database.
 */
export function decodedBody(
  raw: Readable,
  compression: 'none' | 'gzip',
  maxBytes = MAX_UNZIPPED_BILLING_FILE_BYTES,
): Readable {
  const limit = byteLimit(
    maxBytes,
    `A billing file is larger than CloudOpt accepts (${String(Math.round(maxBytes / 1024 ** 3))} GB unzipped).`,
  );
  const onError = () => undefined; // errors surface on the returned stream
  if (compression === 'none') return pipeline(raw, limit, onError);
  return pipeline(raw, createGunzip(), limit, onError);
}
