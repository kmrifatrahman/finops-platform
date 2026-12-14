/** Builds the per-request Content-Security-Policy (nonce-based, strict-dynamic). */
export function buildCsp({
  nonce,
  apiOrigin,
  identityOrigin,
  isDev,
  secure,
}: {
  nonce: string;
  apiOrigin: string;
  /** The OIDC provider: sign-out posts here, then redirects to its logout page. */
  identityOrigin?: string;
  isDev: boolean;
  /** Page served over HTTPS: upgrade any http:// subresource requests. */
  secure: boolean;
}): string {
  const directives = [
    `default-src 'self'`,
    // React needs eval in development only, for error overlays and stack reconstruction.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ''}`,
    `style-src 'self' 'nonce-${nonce}'`,
    `img-src 'self' blob: data:`,
    `font-src 'self'`,
    // The browser calls the API directly; dev also needs the HMR websocket.
    `connect-src 'self' ${apiOrigin}${isDev ? ' ws:' : ''}`,
    `object-src 'none'`,
    `base-uri 'self'`,
    `form-action 'self'${identityOrigin ? ` ${identityOrigin}` : ''}`,
    `frame-ancestors 'none'`,
    ...(secure ? ['upgrade-insecure-requests'] : []),
  ];
  return directives.join('; ');
}

/** Origin of the API the browser talks to. */
export function apiBaseUrl(): string {
  return process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';
}
