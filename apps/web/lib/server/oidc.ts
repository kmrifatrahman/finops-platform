import * as client from 'openid-client';
import { webEnv } from './env';

let configuration: Promise<client.Configuration> | undefined;

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Plain http is accepted only for an IdP on this machine (local Keycloak); anything else needs https. */
export function allowsInsecureIssuer(issuer: URL): boolean {
  return issuer.protocol === 'http:' && LOOPBACK_HOSTS.has(issuer.hostname);
}

/** OIDC client configuration from the issuer's discovery document (cached; retried on failure). */
export function oidcConfig(): Promise<client.Configuration> {
  const env = webEnv();
  configuration ??= (async () => {
    const issuer = new URL(env.OIDC_ISSUER_URL);
    const insecure = allowsInsecureIssuer(issuer);
    if (issuer.protocol !== 'https:' && !insecure) {
      throw new Error('OIDC_ISSUER_URL must use https unless the IdP runs on localhost');
    }
    return client.discovery(
      issuer,
      env.OIDC_CLIENT_ID,
      env.OIDC_CLIENT_SECRET,
      undefined,
      // Local Keycloak runs on plain http; any non-loopback http issuer is refused above. The library flags this
      // helper as deprecated only so that its use stands out in review.
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      insecure ? { execute: [client.allowInsecureRequests] } : undefined,
    );
  })().catch((error: unknown) => {
    configuration = undefined;
    throw error;
  });
  return configuration;
}

export function callbackUrl(): string {
  return new URL('/auth/callback', webEnv().WEB_URL).toString();
}

export function signedOutUrl(): string {
  return new URL('/signed-out', webEnv().WEB_URL).toString();
}

/** Only same-site relative paths are allowed as post-login destinations (no open redirects). */
export function safeReturnTo(value: string | null | undefined): string {
  if (!value?.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return '/';
  return value;
}

export { client };
