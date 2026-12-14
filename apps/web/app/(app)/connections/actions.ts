'use server';

import { connectionSchema, createConnectionSchema } from '@finops/contracts';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { ApiError, apiCall } from '@/lib/server/api';
import { getAppContext } from '@/lib/server/app-context';

export interface ConnectionFormState {
  error?: string;
  fieldErrors?: Record<string, string>;
  /** What the user typed, so the form refills after an error (React resets forms after actions). */
  values?: Record<string, string>;
}

function submittedValues(formData: FormData): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [key, value] of formData.entries()) {
    if (typeof value === 'string' && !key.startsWith('$')) values[key] = value.slice(0, 300);
  }
  return values;
}

/** Turns "config.accountId" style form fields into the nested contract shape; blanks use defaults. */
function formToInput(formData: FormData): Record<string, unknown> {
  const config: Record<string, string> = {};
  const input: Record<string, unknown> = { config };
  for (const [key, raw] of formData.entries()) {
    if (typeof raw !== 'string' || key.startsWith('$')) continue;
    const value = raw.trim();
    if (key.startsWith('config.')) {
      if (value) config[key.slice('config.'.length)] = value;
    } else if (key === 'provider' || key === 'name') {
      input[key] = value;
    }
  }
  return input;
}

export async function createConnection(
  _previous: ConnectionFormState,
  formData: FormData,
): Promise<ConnectionFormState> {
  const { current, activeTenant } = await getAppContext();
  if (!activeTenant) redirect('/');

  const values = submittedValues(formData);
  const parsed = createConnectionSchema.safeParse(formToInput(formData));
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path.join('.');
      fieldErrors[key] ??= issue.message;
    }
    return { error: 'Please correct the highlighted fields.', fieldErrors, values };
  }

  let id: string;
  try {
    const created = await apiCall(current.session, '/connections', connectionSchema, {
      method: 'POST',
      body: parsed.data,
      tenantId: activeTenant.tenantId,
    });
    id = created.id;
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      return { fieldErrors: { name: 'A connection with this name already exists.' }, values };
    }
    if (error instanceof ApiError && error.status === 403) {
      return { error: 'Only Owners and Admins can add cloud connections.', values };
    }
    return { error: 'The connection could not be saved. Please try again.', values };
  }
  revalidatePath('/connections');
  redirect(`/connections/${id}`);
}

export async function deleteConnection(formData: FormData): Promise<void> {
  const { current, activeTenant } = await getAppContext();
  const id = z.uuid().safeParse(formData.get('id'));
  if (!activeTenant || !id.success) redirect('/connections');
  await apiCall(current.session, `/connections/${id.data}`, z.unknown(), {
    method: 'DELETE',
    tenantId: activeTenant.tenantId,
  });
  revalidatePath('/connections');
  redirect('/connections');
}
