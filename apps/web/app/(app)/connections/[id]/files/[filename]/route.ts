import { onboardingSchema } from '@finops/contracts';
import { NextResponse } from 'next/server';
import { ApiError, apiCall } from '@/lib/server/api';
import { getAppContext } from '@/lib/server/app-context';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Downloads one onboarding template as a file. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string; filename: string }> },
): Promise<NextResponse> {
  const { id, filename } = await params;
  if (!UUID.test(id)) return new NextResponse('Not found', { status: 404 });
  const { current, activeTenant } = await getAppContext();
  if (!activeTenant) return new NextResponse('Not found', { status: 404 });

  let onboarding;
  try {
    onboarding = await apiCall(current.session, `/connections/${id}/onboarding`, onboardingSchema, {
      tenantId: activeTenant.tenantId,
    });
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 403)) {
      return new NextResponse('Not found', { status: 404 });
    }
    throw error;
  }
  // Only names the API generated are served; nothing from the URL reaches a header unchecked.
  const artifact = onboarding.artifacts.find((a) => a.filename === filename);
  if (!artifact) return new NextResponse('Not found', { status: 404 });

  return new NextResponse(artifact.content, {
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'content-disposition': `attachment; filename="${artifact.filename}"`,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}
