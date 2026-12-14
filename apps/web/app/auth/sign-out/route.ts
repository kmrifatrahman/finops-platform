import { type NextRequest, NextResponse } from 'next/server';
import { webEnv } from '@/lib/server/env';
import { client, oidcConfig, signedOutUrl } from '@/lib/server/oidc';
import { deleteSession, getSession, sessionCookieName } from '@/lib/server/session';

/** POST only, same origin only: signs out here and at the IdP (RP-initiated logout). */
export async function POST(request: NextRequest): Promise<NextResponse> {
  if (request.headers.get('origin') !== new URL(webEnv().WEB_URL).origin) {
    return new NextResponse('Forbidden', { status: 403 });
  }
  const current = await getSession();
  let destination = signedOutUrl();
  if (current) {
    await deleteSession(current.id);
    try {
      destination = client
        .buildEndSessionUrl(await oidcConfig(), {
          post_logout_redirect_uri: signedOutUrl(),
          ...(current.session.idToken ? { id_token_hint: current.session.idToken } : {}),
        })
        .toString();
    } catch {
      // IdP unavailable: the local session is gone, which is what matters.
    }
  }
  const response = NextResponse.redirect(destination, 303);
  response.cookies.delete(sessionCookieName());
  return response;
}
