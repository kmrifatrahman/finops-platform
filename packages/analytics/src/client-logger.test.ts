import { describe, expect, it, vi } from 'vitest';
import { clickHouseLogger } from './client-logger.js';

describe('clickHouseLogger', () => {
  // Regression: every failed request printed a multi-line console dump during an outage (15 Dec).
  it('writes one structured line per distinct problem, not one per failed request', () => {
    const sink = { warn: vi.fn() };
    const LoggerClass = clickHouseLogger(sink);
    const logger = new LoggerClass();
    const refused = Object.assign(new Error(''), { code: 'ECONNREFUSED' });
    for (let i = 0; i < 50; i++) {
      logger.error({ module: 'Connection', message: 'Exec: HTTP request error.', err: refused });
    }
    expect(sink.warn).toHaveBeenCalledTimes(1);
    expect(sink.warn).toHaveBeenCalledWith(
      { err: 'Connection: Exec: HTTP request error. — caused by: ECONNREFUSED' },
      'clickhouse client',
    );
  });

  it('ignores trace, debug and info', () => {
    const sink = { warn: vi.fn() };
    const logger = new (clickHouseLogger(sink))();
    logger.info({ module: 'Client', message: 'hello' });
    logger.debug({ module: 'Client', message: 'hello' });
    expect(sink.warn).not.toHaveBeenCalled();
  });
});
