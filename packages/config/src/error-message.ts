/**
 * A loggable one-line reason for an error. Connection failures are often AggregateErrors with an
 * empty message, so fall back to the error code, then the name. Wrapped errors (e.g. Drizzle's
 * "Failed query: ...") hide the real reason in `cause`, so causes are appended (up to 3 deep).
 */
export function errorMessage(error: unknown, depth = 0): string {
  if (!(error instanceof Error)) return String(error);
  const code = (error as { code?: unknown }).code;
  const own = error.message || (typeof code === 'string' ? code : '') || error.name;
  if (error.cause === undefined || depth >= 3) return own;
  return `${own} — caused by: ${errorMessage(error.cause, depth + 1)}`;
}
