import { TENANT_HEADER } from '@finops/contracts';
import { type z } from 'zod';
import { webEnv } from './env';
import { type Session } from './session';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

interface ApiRequest {
  method?: 'GET' | 'POST' | 'DELETE';
  body?: unknown;
  tenantId?: string | null;
}

/** Server-side call to the API with the user's access token. Tokens never reach the browser. */
export async function apiCall<S extends z.ZodType>(
  session: Session,
  path: string,
  schema: S,
  { method = 'GET', body, tenantId }: ApiRequest = {},
): Promise<z.infer<S>> {
  const headers: Record<string, string> = { authorization: `Bearer ${session.accessToken}` };
  if (tenantId) headers[TENANT_HEADER] = tenantId;
  if (body !== undefined) headers['content-type'] = 'application/json';

  const res = await fetch(new URL(path, webEnv().API_URL), {
    method,
    headers,
    cache: 'no-store',
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    let message = res.statusText;
    try {
      const err = (await res.json()) as { message?: unknown };
      if (typeof err.message === 'string') message = err.message;
      else if (Array.isArray(err.message)) message = err.message.join('; ');
    } catch {
      // keep statusText
    }
    throw new ApiError(res.status, message);
  }
  if (res.status === 204) return schema.parse(undefined);
  return schema.parse(await res.json());
}
