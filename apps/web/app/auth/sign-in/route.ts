import { NextResponse } from 'next/server';
import { callbackUrl, client, oidcConfig, safeReturnTo } from '@/lib/server/oidc';
import {
  cookieOptions,
  FLOW_TTL_SECONDS,
  flowCookieName,
  newId,
  saveFlow,
} from '@/lib/server/session';

/** Starts the authorization code flow with PKCE, state and nonce. */
export async function GET(request: Request): Promise<NextResponse> {
  const config = await oidcConfig();
  const codeVerifier = client.randomPKCECodeVerifier();
  const state = client.randomState();
  const nonce = client.randomNonce();
  const flowId = newId();
  await saveFlow(flowId, {
    state,
    nonce,
    codeVerifier,
    returnTo: safeReturnTo(new URL(request.url).searchParams.get('returnTo')),
  });

  const url = client.buildAuthorizationUrl(config, {
    redirect_uri: callbackUrl(),
    scope: 'openid email profile',
    code_challenge: await client.calculatePKCECodeChallenge(codeVerifier),
    code_challenge_method: 'S256',
    state,
    nonce,
  });
  const response = NextResponse.redirect(url, 303);
  response.cookies.set(flowCookieName(), flowId, cookieOptions(FLOW_TTL_SECONDS));
  return response;
}
