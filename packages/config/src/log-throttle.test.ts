import { describe, expect, it, vi } from 'vitest';
import { throttledErrorLog } from './log-throttle.js';

describe('throttledErrorLog', () => {
  it('logs a repeating error once per window, with the number suppressed', () => {
    const write = vi.fn();
    let t = 0;
    const log = throttledErrorLog(write, { windowMs: 60_000, now: () => t });
    const refused = Object.assign(new Error(''), { code: 'ECONNREFUSED' });

    for (let i = 0; i < 120; i++) {
      log(refused); // about two a second for a minute, like ioredis reconnecting
      t += 500;
    }
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenLastCalledWith({ err: 'ECONNREFUSED' });

    log(refused);
    expect(write).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenLastCalledWith({ err: 'ECONNREFUSED', suppressed: 119 });
  });

  it('logs a different error straight away', () => {
    const write = vi.fn();
    const log = throttledErrorLog(write, { now: () => 0 });
    log(new Error('ECONNREFUSED'));
    log(new Error('NOAUTH Authentication required'));
    expect(write).toHaveBeenCalledTimes(2);
  });
});
