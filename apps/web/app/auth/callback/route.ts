import { type NextRequest, NextResponse } from 'next/server';
import { webEnv } from '@/lib/server/env';
import { client, oidcConfig } from '@/lib/server/oidc';
import {
  cookieOptions,
  flowCookieName,
  newId,
  saveSession,
  sessionCookieName,
  sessionFromTokens,
  takeFlow,
} from '@/lib/server/session';

const failed = (reason: string) => {
  const response = NextResponse.redirect(
    new URL(`/signed-out?reason=${encodeURIComponent(reason)}`, webEnv().WEB_URL),
    303,
  );
  response.cookies.delete(flowCookieName());
  return response;
};

/** Completes sign-in: checks state, PKCE and nonce, then starts a server-side session. */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const flowId = request.cookies.get(flowCookieName())?.value;
  const flow = flowId ? await takeFlow(flowId) : null;
  if (!flow) return failed('expired');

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
  response.cookies.set(sessionCookieName(), sessionId, cookieOptions(10 * 60 * 60));
  return response;
}
