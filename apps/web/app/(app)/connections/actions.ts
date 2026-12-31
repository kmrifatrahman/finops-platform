'use server';

import {
  ACCOUNT_ALREADY_CONNECTED,
  type CloudProvider,
  connectionCheckSchema,
  connectionSchema,
  createConnectionSchema,
  ingestionRunSchema,
} from '@finops/contracts';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { ApiError, apiCall } from '@/lib/server/api';
import { getAppContext } from '@/lib/server/app-context';

/** The field that names the cloud account, per provider. */
const ACCOUNT_FIELD: Record<CloudProvider, string> = {
  aws: 'config.accountId',
  azure: 'config.subscriptionId',
  gcp: 'config.billingAccountId',
};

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
    if (error instanceof ApiError && error.message === ACCOUNT_ALREADY_CONNECTED) {
      return {
        fieldErrors: { [ACCOUNT_FIELD[parsed.data.provider]]: ACCOUNT_ALREADY_CONNECTED },
        values,
      };
    }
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

export interface SyncState {
  error?: string;
}

/** Asks the API to sync a connection now; the page polls the runs while it is in progress. */
export async function syncConnection(_previous: SyncState, formData: FormData): Promise<SyncState> {
  const { current, activeTenant } = await getAppContext();
  const id = z.uuid().safeParse(formData.get('id'));
  if (!activeTenant || !id.success) redirect('/connections');
  try {
    await apiCall(current.session, `/connections/${id.data}/sync`, ingestionRunSchema, {
      method: 'POST',
      tenantId: activeTenant.tenantId,
    });
  } catch (error) {
    if (error instanceof ApiError && (error.status === 409 || error.status === 503)) {
      revalidatePath(`/connections/${id.data}`);
      return {
        error:
          error.status === 409
            ? 'A sync is already in progress.'
            : 'The sync is queued and will start as soon as the job queue is available.',
      };
    }
    if (error instanceof ApiError && error.status === 403) {
      return { error: 'Only Owners and Admins can start a sync.' };
    }
    return { error: 'The sync could not be started. Please try again.' };
  }
  revalidatePath(`/connections/${id.data}`);
  return {};
}

/** Asks the API to check a connection now; the page polls while the worker does it. */
export async function checkConnection(
  _previous: SyncState,
  formData: FormData,
): Promise<SyncState> {
  const { current, activeTenant } = await getAppContext();
  const id = z.uuid().safeParse(formData.get('id'));
  if (!activeTenant || !id.success) redirect('/connections');
  let error: string | undefined;
  try {
    await apiCall(current.session, `/connections/${id.data}/check`, connectionCheckSchema, {
      method: 'POST',
      tenantId: activeTenant.tenantId,
    });
  } catch (e) {
    const status = e instanceof ApiError ? e.status : 0;
    if (status === 403) error = 'Only Owners and Admins can check a connection.';
    else if (status === 503) error = 'The check starts as soon as the job queue is available.';
    // 409: CloudOpt is checking already, which the refreshed page shows.
    else if (status !== 409) error = 'The check could not be started. Please try again.';
  }
  revalidatePath(`/connections/${id.data}`);
  return error ? { error } : {};
}
