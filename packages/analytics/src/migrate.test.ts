import { describe, expect, it } from 'vitest';
import { splitStatements } from './migrate.js';

describe('splitStatements', () => {
  it('splits on line-ending semicolons and drops comment lines', () => {
    const sql = '-- header\nCREATE TABLE a (x UInt8);\n\n-- note\nCREATE TABLE b\n(y UInt8);\n';
    expect(splitStatements(sql)).toEqual(['CREATE TABLE a (x UInt8)', 'CREATE TABLE b\n(y UInt8)']);
  });
});
