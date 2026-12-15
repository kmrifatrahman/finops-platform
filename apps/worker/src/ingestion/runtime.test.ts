import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveFromWorkspace } from './runtime.js';

describe('resolveFromWorkspace', () => {
  it('resolves relative paths from the folder holding pnpm-workspace.yaml', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ws-'));
    try {
      await writeFile(join(root, 'pnpm-workspace.yaml'), '');
      const nested = join(root, 'apps', 'worker');
      expect(resolveFromWorkspace('.data/raw', nested)).toBe(resolve(root, '.data/raw'));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('keeps absolute paths', () => {
    const absolute = resolve('/srv/raw');
    expect(resolveFromWorkspace(absolute)).toBe(absolute);
  });
});
