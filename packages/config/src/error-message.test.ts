import { describe, expect, it } from 'vitest';
import { errorMessage } from './error-message.js';

describe('errorMessage', () => {
  it('uses the message when there is one', () => {
    expect(errorMessage(new Error('boom'))).toBe('boom');
  });

  it('falls back to the error code for empty AggregateErrors', () => {
    const error = Object.assign(new AggregateError([], ''), { code: 'ECONNREFUSED' });
    expect(errorMessage(error)).toBe('ECONNREFUSED');
  });

  it('handles non-Error values', () => {
    expect(errorMessage('plain')).toBe('plain');
  });

  // Regression: a failing maintenance job logged only Drizzle's "Failed query", not why (15 Dec).
  it('includes the cause of wrapped errors', () => {
    const pgError = Object.assign(new Error('permission denied for table connection_purges'), {
      code: '42501',
    });
    const wrapped = new Error('Failed query: select 1', { cause: pgError });
    expect(errorMessage(wrapped)).toBe(
      'Failed query: select 1 — caused by: permission denied for table connection_purges',
    );
  });

  it('stops after a few levels of causes', () => {
    let error = new Error('level 0');
    for (let i = 1; i <= 6; i++) error = new Error(`level ${i}`, { cause: error });
    expect(errorMessage(error).split('caused by').length).toBe(4);
  });
});
