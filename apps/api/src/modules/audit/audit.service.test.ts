import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { decodeCursor, encodeCursor } from './audit.service.js';

describe('audit log cursor', () => {
  it('round-trips time and id', () => {
    const at = new Date('2026-12-14T10:00:00.123Z');
    const id = '3f2b8c1e-7d4a-4e9b-8c6f-0a1b2c3d4e5f';
    const [decodedAt, decodedId] = decodeCursor(encodeCursor(at, id));
    expect(decodedAt.toISOString()).toBe(at.toISOString());
    expect(decodedId).toBe(id);
  });

  it.each(['garbage', Buffer.from('["x","y"]').toString('base64url'), ''])(
    'rejects malformed cursor %j',
    (cursor) => {
      expect(() => decodeCursor(cursor)).toThrow(BadRequestException);
    },
  );
});
