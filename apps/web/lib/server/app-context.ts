import { type Me, meSchema, type TenantMembership } from '@finops/contracts';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { apiCall } from './api';
import { type CurrentSession, getSession } from './session';

export interface AppContext {
  current: CurrentSession;
  me: Me;
  /** Null only when the user belongs to no tenant yet. */
  activeTenant: TenantMembership | null;
}

/** Per-request: session (or redirect to sign-in), the caller's tenants and the active one. */
export const getAppContext = cache(async (): Promise<AppContext> => {
  const current = await getSession();
  if (!current) redirect('/auth/sign-in');
  const me = await apiCall(current.session, '/me', meSchema);
  const activeTenant =
    me.memberships.find((m) => m.tenantId === current.session.activeTenantId) ??
    me.memberships[0] ??
    null;
  return { current, me, activeTenant };
});
