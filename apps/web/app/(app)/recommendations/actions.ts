'use server';

import {
  recommendationDetailSchema,
  requestScansResultSchema,
  updateRecommendationSchema,
} from '@finops/contracts';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { ApiError, apiCall } from '@/lib/server/api';
import { getAppContext } from '@/lib/server/app-context';

export interface ActionState {
  error?: string;
}

/** Asks for a read-only scan of the organisation's AWS accounts; the page polls while it runs. */
export async function startScan(): Promise<ActionState> {
  const { current, activeTenant } = await getAppContext();
  if (!activeTenant) redirect('/');
  try {
    await apiCall(current.session, '/recommendations/scan', requestScansResultSchema, {
      method: 'POST',
      tenantId: activeTenant.tenantId,
    });
  } catch (error) {
    revalidatePath('/recommendations');
    const status = error instanceof ApiError ? error.status : 0;
    if (status === 409) return { error: 'A scan is already in progress.' };
    if (status === 503) return { error: 'The scan is queued and will start as soon as possible.' };
    if (status === 403) return { error: 'Only Owners and Admins can start a scan.' };
    return { error: 'The scan could not be started. Please try again.' };
  }
  revalidatePath('/recommendations');
  return {};
}

export async function setStatus(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const { current, activeTenant } = await getAppContext();
  const id = z.uuid().safeParse(formData.get('id'));
  if (!activeTenant || !id.success) redirect('/recommendations');
  const note = formData.get('note');
  const status = formData.get('status');
  const body = updateRecommendationSchema.safeParse({
    status,
    ...(typeof note === 'string' && note.trim() ? { note } : {}),
    ...(status === 'snoozed' ? { snoozeDays: 30 } : {}),
  });
  if (!body.success) return { error: 'Please shorten the note to 500 characters.' };
  try {
    await apiCall(
      current.session,
      `/recommendations/${id.data}/status`,
      recommendationDetailSchema,
      { method: 'POST', body: body.data, tenantId: activeTenant.tenantId },
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) return { error: error.message };
    if (error instanceof ApiError && error.status === 403) {
      return { error: 'Your role can view recommendations but not change them.' };
    }
    return { error: 'The change could not be saved. Please try again.' };
  }
  revalidatePath('/recommendations', 'layout');
  return {};
}
