import { createHash, randomBytes } from 'node:crypto';
import { cookies } from 'next/headers';
import { z } from 'zod';
import { isSecure, webEnv } from './env';
import { client, oidcConfig } from './oidc';
import { redis } from './redis';
import { deriveKey, seal, unseal } from './seal';

const SESSION_TTL_SECONDS = 10 * 60 * 60; // matches the IdP's maximum SSO session
// Matches Keycloak's login-page lifespan (accessCodeLifespanLogin, 30 min): a shorter value rejects
// people who took their time on the login page even though the IdP accepted them.
export const FLOW_TTL_SECONDS = 30 * 60;
const REFRESH_SKEW_MS = 30_000;

const sessionSchema = z.object({
  subject: z.string(),
  email: z.string().nullable(),
  name: z.string().nullable(),
  accessToken: z.string(),
  refreshToken: z.string().nullable(),
  idToken: z.string().nullable(),
  /** Epoch ms when the access token expires. */
  expiresAt: z.number(),
  activeTenantId: z.uuid().nullable(),
});
export type Session = z.infer<typeof sessionSchema>;

const flowSchema = z.object({
  state: z.string(),
  nonce: z.string(),
  codeVerifier: z.string(),
  returnTo: z.string(),
});
export type LoginFlow = z.infer<typeof flowSchema>;

export function sessionCookieName(): string {
  return isSecure() ? '__Host-finops_session' : 'finops_session';
}

export function flowCookieName(): string {
  return isSecure() ? '__Host-finops_flow' : 'finops_flow';
}

/** Marks that the callback already restarted sign-in once, so a lost flow can't cause a loop. */
export function retryCookieName(): string {
  return isSecure() ? '__Host-finops_auth_retry' : 'finops_auth_retry';
}

export function cookieOptions(maxAge: number) {
  return { httpOnly: true, secure: isSecure(), sameSite: 'lax' as const, path: '/', maxAge };
}

// Redis keys hold a hash of the cookie value, so a Redis dump does not reveal usable session ids.
const hashId = (id: string) => createHash('sha256').update(id).digest('base64url');
const sessionKey = (id: string) => `web:session:${hashId(id)}`;
const flowKey = (id: string) => `web:oidc-flow:${hashId(id)}`;
const sessionKeyBytes = () => deriveKey(webEnv().SESSION_SECRET, 'session-v1');
const flowKeyBytes = () => deriveKey(webEnv().SESSION_SECRET, 'oidc-flow-v1');

export const newId = () => randomBytes(32).toString('base64url');

async function readSealed<S extends z.ZodType>(
  key: string,
  cryptoKey: Buffer,
  schema: S,
): Promise<z.infer<S> | null> {
  const raw = await redis().get(key);
  if (!raw) return null;
  const parsed = schema.safeParse(unseal(cryptoKey, raw, key));
  return parsed.success ? parsed.data : null;
}

export async function saveFlow(id: string, flow: LoginFlow): Promise<void> {
  const key = flowKey(id);
  await redis().set(key, seal(flowKeyBytes(), flow, key), 'EX', FLOW_TTL_SECONDS);
}

/** Reads and deletes the flow (single use). */
export async function takeFlow(id: string): Promise<LoginFlow | null> {
  const key = flowKey(id);
  const flow = await readSealed(key, flowKeyBytes(), flowSchema);
  await redis().del(key);
  return flow;
}

export async function saveSession(id: string, session: Session): Promise<void> {
  const key = sessionKey(id);
  await redis().set(key, seal(sessionKeyBytes(), session, key), 'EX', SESSION_TTL_SECONDS);
}

export async function deleteSession(id: string): Promise<void> {
  await redis().del(sessionKey(id));
}

export function sessionFromTokens(
  tokens: client.TokenEndpointResponse & client.TokenEndpointResponseHelpers,
  previous?: Session,
): Session {
  const claims = tokens.claims();
  const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
  return {
    subject: str(claims?.sub) ?? previous?.subject ?? '',
    email: str(claims?.email) ?? previous?.email ?? null,
    name: str(claims?.name) ?? previous?.name ?? null,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token ?? previous?.refreshToken ?? null,
    idToken: tokens.id_token ?? previous?.idToken ?? null,
    expiresAt: Date.now() + (tokens.expiresIn() ?? 60) * 1000,
    activeTenantId: previous?.activeTenantId ?? null,
  };
}

export interface CurrentSession {
  id: string;
  session: Session;
}

/**
 * The signed-in session for this request, with the access token refreshed when it is about to
 * expire. Returns null when signed out or when the IdP refuses the refresh.
 */
export async function getSession(): Promise<CurrentSession | null> {
  const id = (await cookies()).get(sessionCookieName())?.value;
  if (!id) return null;
  const session = await readSealed(sessionKey(id), sessionKeyBytes(), sessionSchema);
  if (!session) return null;
  if (session.expiresAt - Date.now() > REFRESH_SKEW_MS) return { id, session };

  if (!session.refreshToken) {
    await deleteSession(id);
    return null;
  }
  try {
    const tokens = await client.refreshTokenGrant(await oidcConfig(), session.refreshToken);
    const refreshed = sessionFromTokens(tokens, session);
    await saveSession(id, refreshed);
    return { id, session: refreshed };
  } catch {
    await deleteSession(id);
    return null;
  }
}

export async function setActiveTenant(current: CurrentSession, tenantId: string): Promise<void> {
  await saveSession(current.id, { ...current.session, activeTenantId: tenantId });
}
