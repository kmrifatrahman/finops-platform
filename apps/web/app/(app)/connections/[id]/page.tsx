import { can } from '@finops/auth';
import {
  cloudAccountId,
  connectionCheckResultSchema,
  connectionSchema,
  ingestionRunListSchema,
  onboardingSchema,
  PROVIDER_LABELS,
} from '@finops/contracts';
import { Download, ExternalLink, TriangleAlert } from 'lucide-react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { CheckPanel } from '@/components/check-panel';
import { ConnectionStatusBadge } from '@/components/connection-status';
import { CopyButton } from '@/components/copy-button';
import { SyncPanel } from '@/components/sync-panel';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ApiError, apiCall } from '@/lib/server/api';
import { getAppContext } from '@/lib/server/app-context';
import { deleteConnection } from '../actions';

export const metadata: Metadata = { title: 'Cloud connection' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function ConnectionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const { current, activeTenant } = await getAppContext();
  if (!activeTenant) return null;
  const opts = { tenantId: activeTenant.tenantId };

  let connection, onboarding, runs, check;
  try {
    [connection, onboarding, { runs }, { check }] = await Promise.all([
      apiCall(current.session, `/connections/${id}`, connectionSchema, opts),
      apiCall(current.session, `/connections/${id}/onboarding`, onboardingSchema, opts),
      apiCall(current.session, `/connections/${id}/runs`, ingestionRunListSchema, opts),
      apiCall(current.session, `/connections/${id}/check`, connectionCheckResultSchema, opts),
    ]);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }
  const canManage = can(activeTenant.role, 'connections:manage');

  const provider = PROVIDER_LABELS[connection.provider];
  const setup = (
    <Card>
      <CardHeader>
        <CardTitle>Set up read-only access</CardTitle>
        <CardDescription>
          Follow these steps in your {provider} account. CloudOpt can only read; it never sees a
          password or key.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {onboarding.launchUrl && (
          <Button
            asChild
            variant={connection.status === 'healthy' ? 'outline' : 'default'}
            className="self-start"
          >
            <a href={onboarding.launchUrl} target="_blank" rel="noopener noreferrer">
              <ExternalLink aria-hidden />
              Open {provider}
            </a>
          </Button>
        )}
        <ol className="list-decimal space-y-2 pl-5 text-sm" data-testid="steps">
          {onboarding.steps.map((step) => (
            <li key={step} className="break-words">
              {step}
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
  const waiting = connection.status === 'pending';

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-muted-foreground text-sm">
            {PROVIDER_LABELS[connection.provider]} · {cloudAccountId(connection)}
          </p>
          <h1 className="text-2xl font-semibold tracking-tight">{connection.name}</h1>
          <div className="mt-2 flex items-center gap-2">
            <ConnectionStatusBadge status={connection.status} />
            {connection.lastError && (
              <span className="text-destructive text-sm">{connection.lastError}</span>
            )}
          </div>
        </div>
        {canManage && (
          <form action={deleteConnection}>
            <input type="hidden" name="id" value={connection.id} />
            <Button type="submit" variant="outline" size="sm">
              Delete connection
            </Button>
          </form>
        )}
      </div>

      {onboarding.warning && (
        <div
          role="note"
          className="flex gap-3 rounded-md border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900"
        >
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          <p>{onboarding.warning}</p>
        </div>
      )}

      {waiting && setup}

      {connection.provider === 'aws' && (
        <Card>
          <CardHeader>
            <CardTitle>Connection check</CardTitle>
            <CardDescription>
              Shows whether CloudOpt can reach your account, find your bills and read your settings.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <CheckPanel
              connectionId={connection.id}
              check={check}
              waiting={waiting}
              canManage={canManage}
            />
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Billing data</CardTitle>
          <CardDescription>
            Syncs load the current and previous month (the first sync loads three months), so
            corrected bills replace earlier data.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <SyncPanel
            connectionId={connection.id}
            lastSyncAt={connection.lastSyncAt}
            runs={runs}
            canManage={canManage}
          />
        </CardContent>
      </Card>

      {!waiting && setup}

      {onboarding.artifacts.map((artifact) => (
        <Card key={artifact.filename}>
          <CardHeader className="flex flex-row items-start justify-between gap-4">
            <div>
              <CardTitle className="font-mono text-base">{artifact.filename}</CardTitle>
              <CardDescription>{artifact.description}</CardDescription>
            </div>
            <div className="flex gap-2">
              <CopyButton text={artifact.content} />
              <Button asChild variant="outline" size="sm">
                <a href={`/connections/${connection.id}/files/${artifact.filename}`} download>
                  <Download aria-hidden />
                  Download
                </a>
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            <pre className="bg-muted max-h-96 overflow-auto rounded-md p-4 text-xs leading-relaxed">
              <code>{artifact.content}</code>
            </pre>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
