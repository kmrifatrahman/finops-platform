// @vitest-environment node
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const takeFlow = vi.fn();
const saveSession = vi.fn();
const authorizationCodeGrant = vi.fn();

vi.mock('@/lib/server/env', () => ({ webEnv: () => ({ WEB_URL: 'http://localhost:3000' }) }));
vi.mock('@/lib/server/oidc', () => ({
  client: { authorizationCodeGrant },
  oidcConfig: () => Promise.resolve({}),
}));
vi.mock('@/lib/server/session', () => ({
  cookieOptions: (maxAge: number) => ({ httpOnly: true, sameSite: 'lax', path: '/', maxAge }),
  flowCookieName: () => 'finops_flow',
  retryCookieName: () => 'finops_auth_retry',
  sessionCookieName: () => 'finops_session',
  newId: () => 'new-session-id',
  sessionFromTokens: () => ({}),
  takeFlow,
  saveSession,
}));

const { GET } = await import('./route');

const callback = (cookies: Record<string, string>) =>
  new NextRequest('http://localhost:3000/auth/callback?code=abc&state=xyz', {
    headers: {
      cookie: Object.entries(cookies)
        .map(([k, v]) => `${k}=${v}`)
        .join('; '),
    },
  });

describe('GET /auth/callback', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('restarts sign-in once when the login flow has expired', async () => {
    takeFlow.mockResolvedValue(null);
    const response = await GET(callback({ finops_flow: 'old' }));
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('http://localhost:3000/auth/sign-in');
    expect(response.cookies.get('finops_auth_retry')?.value).toBe('1');
    expect(authorizationCodeGrant).not.toHaveBeenCalled();
  });

  it('restarts sign-in when the flow cookie is missing entirely', async () => {
    const response = await GET(callback({}));
    expect(response.headers.get('location')).toBe('http://localhost:3000/auth/sign-in');
    expect(takeFlow).not.toHaveBeenCalled();
  });

  it('shows the error instead of looping when the restart also lost its flow', async () => {
    takeFlow.mockResolvedValue(null);
    const response = await GET(callback({ finops_flow: 'old', finops_auth_retry: '1' }));
    expect(response.headers.get('location')).toBe(
      'http://localhost:3000/signed-out?reason=expired',
    );
    expect(response.cookies.get('finops_auth_retry')?.value).toBe('');
  });

  it('starts a session and clears the retry marker on success', async () => {
    takeFlow.mockResolvedValue({
      state: 's',
      nonce: 'n',
      codeVerifier: 'v',
      returnTo: '/connections',
    });
    authorizationCodeGrant.mockResolvedValue({});
    const response = await GET(callback({ finops_flow: 'f', finops_auth_retry: '1' }));
    expect(response.headers.get('location')).toBe('http://localhost:3000/connections');
    expect(response.cookies.get('finops_session')?.value).toBe('new-session-id');
    expect(response.cookies.get('finops_auth_retry')?.value).toBe('');
    expect(saveSession).toHaveBeenCalledOnce();
  });

  it('does not retry when the IdP rejects the code', async () => {
    takeFlow.mockResolvedValue({ state: 's', nonce: 'n', codeVerifier: 'v', returnTo: '/' });
    authorizationCodeGrant.mockRejectedValue(new Error('invalid_grant'));
    const response = await GET(callback({ finops_flow: 'f' }));
    expect(response.headers.get('location')).toBe(
      'http://localhost:3000/signed-out?reason=sign-in-failed',
    );
  });
});
