/** Every AWS operation CloudOpt may send. All of them only read (AssumeRole issues a short token). */
export const AWS_READ_OPERATIONS: ReadonlySet<string> = new Set([
  'AssumeRoleCommand',
  'GetCallerIdentityCommand',
  'GetObjectCommand',
  'ListObjectsV2Command',
]);

type Handler = (args: unknown) => Promise<unknown>;
/** The part of an SDK client's middleware stack used here (its own type is generic per service). */
interface Stack {
  add(
    middleware: (next: Handler, context: { commandName?: string }) => Handler,
    options: { step: 'initialize'; name: string; priority: 'high' },
  ): void;
}

/**
 * Makes an AWS client refuse, before anything is sent, every operation that is not on the list
 * above. The customer's role is read-only anyway; this also holds when a developer's own login,
 * which may be allowed to do much more, is used (AWS_ACCESS_MODE=login).
 */
export function readOnlyClient<C extends { middlewareStack: object }>(client: C): C {
  (client.middlewareStack as unknown as Stack).add(
    (next, context) => (args) => {
      const name = context.commandName ?? 'an unknown operation';
      return AWS_READ_OPERATIONS.has(name)
        ? next(args)
        : Promise.reject(new Error(`Blocked: ${name} is not a read-only AWS operation`));
    },
    { step: 'initialize', name: 'cloudoptReadOnly', priority: 'high' },
  );
  return client;
}
