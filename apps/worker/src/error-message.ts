/**
 * A loggable one-line reason for an error. Connection failures are often AggregateErrors
 * with an empty message, so fall back to the error code, then the name.
 */
export function errorMessage(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const code = (error as { code?: unknown }).code;
  return error.message || (typeof code === 'string' ? code : '') || error.name;
}
