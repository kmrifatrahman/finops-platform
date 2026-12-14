import { describe, expect, it } from 'vitest';
import { buildCsp } from './csp';

describe('buildCsp', () => {
  it('locks production down to the nonce and the API origin', () => {
    const csp = buildCsp({
      nonce: 'abc',
      apiOrigin: 'https://api.example.com',
      isDev: false,
      secure: true,
    });
    expect(csp).toContain("script-src 'self' 'nonce-abc' 'strict-dynamic'");
    expect(csp).toContain("connect-src 'self' https://api.example.com");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain('upgrade-insecure-requests');
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).not.toContain('unsafe-inline');
  });

  it('does not upgrade requests when the page itself is served over HTTP', () => {
    const csp = buildCsp({
      nonce: 'n',
      apiOrigin: 'http://localhost:4000',
      isDev: false,
      secure: false,
    });
    expect(csp).not.toContain('upgrade-insecure-requests');
  });

  it('only relaxes eval and websockets in development', () => {
    const csp = buildCsp({
      nonce: 'abc',
      apiOrigin: 'http://localhost:4000',
      isDev: true,
      secure: false,
    });
    expect(csp).toContain("'unsafe-eval'");
    expect(csp).toContain('ws:');
    expect(csp).not.toContain('upgrade-insecure-requests');
  });

  it('lets forms reach the identity provider only when configured', () => {
    const base = { nonce: 'n', apiOrigin: 'http://api.test', isDev: false, secure: false };
    expect(buildCsp(base)).toContain("form-action 'self';");
    expect(buildCsp({ ...base, identityOrigin: 'https://login.example.com' })).toContain(
      "form-action 'self' https://login.example.com;",
    );
  });
});
