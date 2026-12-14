import { createRemoteJWKSet, type JWTPayload, jwtVerify, type JWTVerifyGetKey } from 'jose';

export interface VerifiedAccessToken {
  issuer: string;
  subject: string;
  email: string | null;
  displayName: string | null;
  expiresAt: Date;
}

export interface AccessTokenVerifierOptions {
  /** Expected `iss`, exactly as the IdP issues it. */
  issuer: string;
  /** Expected `aud` (this API). */
  audience: string;
  /** Key source; defaults to the issuer's JWKS found through OIDC discovery. */
  getKey?: JWTVerifyGetKey;
  fetch?: typeof globalThis.fetch;
}

export type AccessTokenVerifier = (token: string) => Promise<VerifiedAccessToken>;

/** Asymmetric algorithms only: rules out alg=none and HMAC key-confusion attacks. */
const ALLOWED_ALGORITHMS = ['RS256', 'PS256', 'ES256'];

function stringClaim(payload: JWTPayload, name: string): string | null {
  const value = payload[name];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** Verifies OIDC access tokens: signature, issuer, audience, expiry. */
export function createAccessTokenVerifier(
  options: AccessTokenVerifierOptions,
): AccessTokenVerifier {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  let keys: Promise<JWTVerifyGetKey> | undefined = options.getKey
    ? Promise.resolve(options.getKey)
    : undefined;

  const discoverKeys = async (): Promise<JWTVerifyGetKey> => {
    const url = `${options.issuer.replace(/\/$/, '')}/.well-known/openid-configuration`;
    const res = await fetchImpl(url);
    if (!res.ok) throw new Error(`OIDC discovery failed with HTTP ${res.status}`);
    const metadata = (await res.json()) as { issuer?: unknown; jwks_uri?: unknown };
    if (metadata.issuer !== options.issuer || typeof metadata.jwks_uri !== 'string') {
      throw new Error('OIDC discovery document does not match the configured issuer');
    }
    return createRemoteJWKSet(new URL(metadata.jwks_uri), { cacheMaxAge: 10 * 60_000 });
  };

  const getKeys = (): Promise<JWTVerifyGetKey> => {
    keys ??= discoverKeys().catch((error: unknown) => {
      keys = undefined; // retry discovery on the next request
      throw error;
    });
    return keys;
  };

  return async (token) => {
    const { payload } = await jwtVerify(token, await getKeys(), {
      issuer: options.issuer,
      audience: options.audience,
      algorithms: ALLOWED_ALGORITHMS,
      clockTolerance: 5,
      requiredClaims: ['sub', 'exp', 'iat'],
    });
    return {
      issuer: options.issuer,
      subject: payload.sub ?? '',
      email: stringClaim(payload, 'email'),
      displayName: stringClaim(payload, 'name') ?? stringClaim(payload, 'preferred_username'),
      expiresAt: new Date((payload.exp ?? 0) * 1000),
    };
  };
}
