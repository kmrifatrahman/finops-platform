import { type NextRequest, NextResponse } from 'next/server';
import { webEnv } from '@/lib/server/env';
import { client, oidcConfig } from '@/lib/server/oidc';
import {
  cookieOptions,
  flowCookieName,
  newId,
  retryCookieName,
  saveSession,
  sessionCookieName,
  sessionFromTokens,
  takeFlow,
} from '@/lib/server/session';

const RETRY_WINDOW_SECONDS = 60;

const failed = (reason: string) => {
  const response = NextResponse.redirect(
    new URL(`/signed-out?reason=${encodeURIComponent(reason)}`, webEnv().WEB_URL),
    303,
  );
  response.cookies.delete(flowCookieName());
  response.cookies.delete(retryCookieName());
  return response;
};

/**
 * The flow is gone (expired, or the login page was opened from an old tab). Restart sign-in once:
 * the IdP still has its own session, so the restart usually completes without a second prompt.
 * A second miss shows the error, so a browser that drops cookies can't loop.
 */
const restartOrFail = (request: NextRequest) => {
  if (request.cookies.has(retryCookieName())) return failed('expired');
  const response = NextResponse.redirect(new URL('/auth/sign-in', webEnv().WEB_URL), 303);
  response.cookies.delete(flowCookieName());
  response.cookies.set(retryCookieName(), '1', cookieOptions(RETRY_WINDOW_SECONDS));
  return response;
};

/** Completes sign-in: checks state, PKCE and nonce, then starts a server-side session. */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const flowId = request.cookies.get(flowCookieName())?.value;
  const flow = flowId ? await takeFlow(flowId) : null;
  if (!flow) return restartOrFail(request);

  // Rebuild the URL from the public origin so it matches the registered redirect URI behind proxies.
  const current = new URL(request.nextUrl.pathname + request.nextUrl.search, webEnv().WEB_URL);
  let tokens;
  try {
    tokens = await client.authorizationCodeGrant(await oidcConfig(), current, {
      pkceCodeVerifier: flow.codeVerifier,
      expectedState: flow.state,
      expectedNonce: flow.nonce,
      idTokenExpected: true,
    });
  } catch {
    return failed('sign-in-failed');
  }

  // A new session id at every sign-in prevents session fixation.
  const sessionId = newId();
  await saveSession(sessionId, sessionFromTokens(tokens));
  const response = NextResponse.redirect(new URL(flow.returnTo, webEnv().WEB_URL), 303);
  response.cookies.delete(flowCookieName());
  response.cookies.delete(retryCookieName());
  response.cookies.set(sessionCookieName(), sessionId, cookieOptions(10 * 60 * 60));
  return response;
}
