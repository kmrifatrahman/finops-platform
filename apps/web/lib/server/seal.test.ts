// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { deriveKey, seal, unseal } from './seal';

const key = deriveKey('x'.repeat(32), 'session-v1');

describe('seal', () => {
  it('round-trips a value', () => {
    const value = { sub: 'abc', n: 1 };
    expect(unseal(key, seal(key, value, 'ctx'), 'ctx')).toEqual(value);
  });

  it('uses a fresh IV each time', () => {
    expect(seal(key, 'a', 'ctx')).not.toBe(seal(key, 'a', 'ctx'));
  });

  it('rejects another context, another key, tampering and garbage', () => {
    const sealed = seal(key, { a: 1 }, 'ctx');
    expect(unseal(key, sealed, 'other')).toBeNull();
    expect(unseal(deriveKey('y'.repeat(32), 'session-v1'), sealed, 'ctx')).toBeNull();
    expect(unseal(deriveKey('x'.repeat(32), 'flow-v1'), sealed, 'ctx')).toBeNull();
    const bytes = Buffer.from(sealed, 'base64url');
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 1;
    expect(unseal(key, bytes.toString('base64url'), 'ctx')).toBeNull();
    expect(unseal(key, 'not-sealed', 'ctx')).toBeNull();
  });
});
