import { type ErrorLogParams, type Logger, type WarnLogParams } from '@clickhouse/client';
import { throttledErrorLog, type ThrottledFields } from '@finops/config';

/** Where client warnings go: the app's structured logger (pino, or Nest's Logger via an adapter). */
export interface LogSink {
  warn(fields: ThrottledFields, msg: string): void;
}

/**
 * Logger class for @clickhouse/client. The default writes multi-line console dumps for every
 * failed request, on top of our own error handling; this writes one structured line per distinct
 * problem and at most one a minute while it repeats (e.g. ClickHouse down).
 */
export function clickHouseLogger(sink: LogSink): new () => Logger {
  const write = throttledErrorLog((fields) => {
    sink.warn(fields, 'clickhouse client');
  });
  return class implements Logger {
    // Routine client chatter is not logged.
    trace(): void {}
    debug(): void {}
    info(): void {}
    warn({ module, message, err }: WarnLogParams): void {
      write(err ? new Error(`${module}: ${message}`, { cause: err }) : `${module}: ${message}`);
    }
    error({ module, message, err }: ErrorLogParams): void {
      write(new Error(`${module}: ${message}`, { cause: err }));
    }
  };
}
