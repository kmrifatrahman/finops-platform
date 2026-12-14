import { createLocalJWKSet, exportJWK, generateKeyPair, type JWK, SignJWT } from 'jose';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createAccessTokenVerifier } from './access-token.js';

const ISSUER = 'http://idp.test/realms/finops';
const AUDIENCE = 'finops-api';

type PrivateKey = Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];

let privateKey: PrivateKey;
let jwk: JWK;

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  privateKey = pair.privateKey;
  jwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256' };
});

const sign = (
  claims: Record<string, unknown> = {},
  opts: { exp?: string; key?: PrivateKey; aud?: string } = {},
) =>
  new SignJWT({ email: 'alice@acme.test', name: 'Alice', ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setIssuer(ISSUER)
    .setAudience(opts.aud ?? AUDIENCE)
    .setSubject('user-123')
    .setIssuedAt()
    .setExpirationTime(opts.exp ?? '5m')
    .sign(opts.key ?? privateKey);

const verifier = () =>
  createAccessTokenVerifier({
    issuer: ISSUER,
    audience: AUDIENCE,
    getKey: createLocalJWKSet({ keys: [jwk] }),
  });

describe('access token verifier', () => {
  it('accepts a valid token and maps its claims', async () => {
    const result = await verifier()(await sign());
    expect(result).toMatchObject({
      issuer: ISSUER,
      subject: 'user-123',
      email: 'alice@acme.test',
      displayName: 'Alice',
    });
  });

  it('rejects the wrong audience', async () => {
    await expect(verifier()(await sign({}, { aud: 'someone-else' }))).rejects.toThrow();
  });

  it('rejects the wrong issuer', async () => {
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer('http://evil.test')
      .setAudience(AUDIENCE)
      .setSubject('x')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(privateKey);
    await expect(verifier()(token)).rejects.toThrow();
  });

  it('rejects expired tokens', async () => {
    await expect(verifier()(await sign({}, { exp: '-1m' }))).rejects.toThrow();
  });

  it('rejects tokens signed with another key', async () => {
    const other = await generateKeyPair('RS256');
    await expect(verifier()(await sign({}, { key: other.privateKey }))).rejects.toThrow();
  });

  it('rejects unsigned (alg=none) tokens', async () => {
    const header = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url');
    const body = Buffer.from(
      JSON.stringify({ iss: ISSUER, aud: AUDIENCE, sub: 'x', iat: 1, exp: 9_999_999_999 }),
    ).toString('base64url');
    await expect(verifier()(`${header}.${body}.`)).rejects.toThrow();
  });

  it('refuses a discovery document for a different issuer', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(
          JSON.stringify({ issuer: 'http://evil.test', jwks_uri: 'http://evil.test/k' }),
        ),
      );
    const v = createAccessTokenVerifier({ issuer: ISSUER, audience: AUDIENCE, fetch: fetchMock });
    await expect(v(await sign())).rejects.toThrow(/does not match/);
  });
});
