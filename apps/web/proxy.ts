import { type NextRequest, NextResponse } from 'next/server';
import { apiBaseUrl, buildCsp } from './lib/csp';

// Adds a fresh CSP nonce to every page request; Next.js applies it to its own scripts.
export function proxy(request: NextRequest): NextResponse {
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const csp = buildCsp({
    nonce,
    apiOrigin: new URL(apiBaseUrl()).origin,
    ...(process.env.OIDC_ISSUER_URL
      ? { identityOrigin: new URL(process.env.OIDC_ISSUER_URL).origin }
      : {}),
    isDev: process.env.NODE_ENV === 'development',
    secure: request.nextUrl.protocol === 'https:',
  });

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', csp);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('Content-Security-Policy', csp);
  return response;
}

export const config = {
  matcher: [
    {
      source: '/((?!api|_next/static|_next/image|favicon.ico).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
