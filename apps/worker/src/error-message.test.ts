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
});
