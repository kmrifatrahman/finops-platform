import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/**
 * Raw billing files exactly as received, kept for reprocessing (CLAUDE.md §2.3). Local disk in
 * development; an Azure Blob Storage implementation follows at go-live (ADR-017).
 */
export interface RawStore {
  put(key: RawKey, body: Readable): Promise<void>;
  open(key: RawKey): Readable;
  /** Deletes every stored file of a connection (all months and loads). */
  removeConnection(target: { tenantId: string; connectionId: string }): Promise<void>;
}

export interface RawKey {
  tenantId: string;
  connectionId: string;
  billingPeriodStart: string;
  loadId: string;
  fileName: string;
}

const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;

/** tenants/{tenant}/connections/{connection}/{YYYY-MM}/{load}/{file}; every segment is checked. */
export function rawKeyPath(key: RawKey): string[] {
  const segments = [
    'tenants',
    key.tenantId,
    'connections',
    key.connectionId,
    key.billingPeriodStart.slice(0, 7),
    key.loadId,
    key.fileName,
  ];
  for (const s of segments) {
    if (!SEGMENT.test(s) || s.includes('..')) throw new Error(`Invalid raw file key segment: ${s}`);
  }
  return segments;
}

export class LocalDiskRawStore implements RawStore {
  private readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
  }

  private path(key: RawKey): string {
    const path = join(this.root, ...rawKeyPath(key));
    if (!path.startsWith(this.root + sep)) throw new Error('Raw file path escapes the store');
    return path;
  }

  /** Writes to a temporary file first, so a half-written file is never read as complete. */
  async put(key: RawKey, body: Readable): Promise<void> {
    const path = this.path(key);
    const partial = `${path}.partial`;
    await mkdir(dirname(path), { recursive: true });
    try {
      await pipeline(body, createWriteStream(partial, { mode: 0o600 }));
      await rename(partial, path);
    } catch (error) {
      await rm(partial, { force: true });
      throw error;
    }
  }

  open(key: RawKey): Readable {
    return createReadStream(this.path(key));
  }

  async removeConnection(target: { tenantId: string; connectionId: string }): Promise<void> {
    const segments = ['tenants', target.tenantId, 'connections', target.connectionId];
    for (const s of segments) {
      if (!SEGMENT.test(s) || s.includes('..'))
        throw new Error(`Invalid raw file key segment: ${s}`);
    }
    const dir = join(this.root, ...segments);
    if (!dir.startsWith(this.root + sep)) throw new Error('Raw file path escapes the store');
    await rm(dir, { recursive: true, force: true });
  }
}
