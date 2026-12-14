'use client';

import { useActionState } from 'react';
import { createOrganisation, type CreateOrganisationState } from '@/app/(app)/actions';
import { Button } from '@/components/ui/button';

export function CreateOrganisationForm() {
  const [state, action, pending] = useActionState<CreateOrganisationState, FormData>(
    createOrganisation,
    {},
  );
  return (
    <form action={action} className="flex flex-col gap-3">
      <label htmlFor="org-name" className="text-sm font-medium">
        Organisation name
      </label>
      <input
        id="org-name"
        name="name"
        required
        minLength={2}
        maxLength={80}
        autoComplete="organization"
        className="bg-background h-9 rounded-md border px-3 text-sm"
        aria-describedby={state.error ? 'org-error' : undefined}
      />
      {state.error && (
        <p id="org-error" role="alert" className="text-destructive text-sm">
          {state.error}
        </p>
      )}
      <Button type="submit" disabled={pending}>
        {pending ? 'Creating…' : 'Create organisation'}
      </Button>
    </form>
  );
}
