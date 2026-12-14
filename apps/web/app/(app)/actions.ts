'use server';

import { createTenantSchema, meSchema, tenantSchema } from '@finops/contracts';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { ApiError, apiCall } from '@/lib/server/api';
import { getSession, setActiveTenant } from '@/lib/server/session';

/** Switches the active tenant, after checking membership with the API. */
export async function switchTenant(formData: FormData): Promise<void> {
  const current = await getSession();
  if (!current) redirect('/auth/sign-in');
  const tenantId = z.uuid().safeParse(formData.get('tenantId'));
  if (!tenantId.success) return;
  const me = await apiCall(current.session, '/me', meSchema);
  if (!me.memberships.some((m) => m.tenantId === tenantId.data)) return;
  await setActiveTenant(current, tenantId.data);
  revalidatePath('/', 'layout');
}

export interface CreateOrganisationState {
  error?: string;
}

export async function createOrganisation(
  _previous: CreateOrganisationState,
  formData: FormData,
): Promise<CreateOrganisationState> {
  const current = await getSession();
  if (!current) redirect('/auth/sign-in');
  const input = createTenantSchema.safeParse({ name: formData.get('name') });
  if (!input.success) return { error: 'Use between 2 and 80 characters.' };
  try {
    const tenant = await apiCall(current.session, '/tenants', tenantSchema, {
      method: 'POST',
      body: input.data,
    });
    await setActiveTenant(current, tenant.id);
  } catch (error) {
    if (error instanceof ApiError && error.status === 429) {
      return { error: 'Too many requests. Please wait a moment and try again.' };
    }
    return { error: 'The organisation could not be created. Please try again.' };
  }
  revalidatePath('/', 'layout');
  redirect('/');
}
