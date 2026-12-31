'use client';

import { type CloudProvider, PROVIDER_LABELS } from '@finops/contracts';
import { useActionState, useState } from 'react';
import { type ConnectionFormState, createConnection } from '@/app/(app)/connections/actions';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

interface Field {
  name: string;
  label: string;
  placeholder?: string;
  hint?: string;
  optional?: boolean;
  /** AWS only: shown for just one of the two ways to get the cost export. */
  setup?: ExportSetup;
}

type ExportSetup = 'create' | 'existing';
const EXPORT_SETUPS: { value: ExportSetup; label: string; hint: string }[] = [
  {
    value: 'create',
    label: 'Create it for me',
    hint: 'Recommended. A new bucket with a daily cost export.',
  },
  {
    value: 'existing',
    label: 'I already have one',
    hint: 'Use an existing cost export or Cost and Usage Report.',
  },
];

const FIELDS: Record<CloudProvider, Field[]> = {
  aws: [
    { name: 'accountId', label: 'AWS account ID', placeholder: '123456789012' },
    {
      name: 'exportBucket',
      label: 'S3 bucket of the cost export',
      placeholder: 'acme-cost-exports',
      setup: 'existing',
    },
    {
      name: 'exportPrefix',
      label: 'Export prefix',
      placeholder: 'reports/daily',
      hint: 'The folder in the bucket, as shown in Billing and Cost Management → Data Exports.',
      setup: 'existing',
    },
    {
      name: 'exportRegion',
      label: 'Bucket region',
      placeholder: 'us-east-1',
      optional: true,
      setup: 'existing',
    },
    { name: 'roleName', label: 'IAM role name', placeholder: 'CloudOptReadOnly', optional: true },
  ],
  azure: [
    { name: 'directoryTenantId', label: 'Entra tenant (directory) ID' },
    { name: 'subscriptionId', label: 'Subscription ID' },
    {
      name: 'storageAccount',
      label: 'Storage account for the cost export',
      placeholder: 'acmecostexports',
      hint: 'Created by the template; 3–24 lowercase letters and digits.',
    },
    { name: 'container', label: 'Container', placeholder: 'cost-exports' },
    { name: 'exportDirectory', label: 'Export directory', placeholder: 'focus', optional: true },
    { name: 'location', label: 'Azure region', placeholder: 'westeurope', optional: true },
  ],
  gcp: [
    { name: 'billingAccountId', label: 'Billing account ID', placeholder: '01ABCD-23EF45-6789AB' },
    { name: 'projectId', label: 'Project with the BigQuery export', placeholder: 'acme-billing' },
    { name: 'dataset', label: 'BigQuery dataset', placeholder: 'billing_export' },
    {
      name: 'table',
      label: 'Detailed usage cost table',
      placeholder: 'gcp_billing_export_resource_v1_01ABCD_23EF45_6789AB',
    },
  ],
};

const inputClass = 'bg-background h-9 w-full rounded-md border px-3 text-sm';

export function ConnectionForm() {
  const [state, action, pending] = useActionState<ConnectionFormState, FormData>(
    createConnection,
    {},
  );
  const [provider, setProvider] = useState<CloudProvider>('aws');
  const [exportSetup, setExportSetup] = useState<ExportSetup>('create');
  const value = (key: string) => state.values?.[key];
  const errorFor = (key: string) => state.fieldErrors?.[key];

  return (
    <form action={action} className="flex flex-col gap-5">
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm font-medium">Cloud provider</legend>
        <div className="grid grid-cols-3 gap-2">
          {(Object.keys(FIELDS) as CloudProvider[]).map((p) => (
            <label
              key={p}
              className={cn(
                'cursor-pointer rounded-md border px-3 py-2 text-center text-sm',
                provider === p && 'border-primary bg-accent font-medium',
              )}
            >
              <input
                type="radio"
                name="provider"
                value={p}
                checked={provider === p}
                onChange={() => {
                  setProvider(p);
                }}
                className="sr-only"
              />
              {PROVIDER_LABELS[p]}
            </label>
          ))}
        </div>
      </fieldset>

      <div className="flex flex-col gap-1">
        <label htmlFor="name" className="text-sm font-medium">
          Connection name
        </label>
        <input
          id="name"
          name="name"
          required
          minLength={2}
          maxLength={80}
          defaultValue={value('name')}
          className={inputClass}
        />
        {errorFor('name') && <p className="text-destructive text-xs">{errorFor('name')}</p>}
      </div>

      {provider === 'aws' && (
        <fieldset>
          <legend className="mb-2 text-sm font-medium">Cost export</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {EXPORT_SETUPS.map((s) => (
              <label
                key={s.value}
                className={cn(
                  'cursor-pointer rounded-md border px-3 py-2 text-sm',
                  exportSetup === s.value && 'border-primary bg-accent',
                )}
              >
                <input
                  type="radio"
                  name="config.exportSetup"
                  value={s.value}
                  checked={exportSetup === s.value}
                  onChange={() => {
                    setExportSetup(s.value);
                  }}
                  className="sr-only"
                />
                <span className="font-medium">{s.label}</span>
                <span className="text-muted-foreground block text-xs">{s.hint}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}

      {FIELDS[provider]
        .filter((f) => !f.setup || f.setup === exportSetup)
        .map((f) => {
          const key = `config.${f.name}`;
          return (
            <div key={`${provider}-${f.name}`} className="flex flex-col gap-1">
              <label htmlFor={key} className="text-sm font-medium">
                {f.label}
                {f.optional && (
                  <span className="text-muted-foreground font-normal"> (optional)</span>
                )}
              </label>
              <input
                id={key}
                name={key}
                required={!f.optional}
                placeholder={f.placeholder}
                defaultValue={value(key)}
                autoComplete="off"
                spellCheck={false}
                className={cn(inputClass, 'font-mono')}
                aria-invalid={errorFor(key) ? true : undefined}
              />
              {errorFor(key) ? (
                <p className="text-destructive text-xs">{errorFor(key)}</p>
              ) : (
                f.hint && <p className="text-muted-foreground text-xs">{f.hint}</p>
              )}
            </div>
          );
        })}

      {state.error && (
        <p role="alert" className="text-destructive text-sm">
          {state.error}
        </p>
      )}
      <div>
        <Button type="submit" disabled={pending}>
          {pending ? 'Saving…' : 'Save and show setup steps'}
        </Button>
      </div>
    </form>
  );
}
