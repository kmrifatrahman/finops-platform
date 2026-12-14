'use client';

import { ROLE_LABELS, type TenantMembership } from '@finops/contracts';
import { switchTenant } from '@/app/(app)/actions';

/** Lists the user's tenants; choosing one switches the active tenant for this session. */
export function TenantSwitcher({
  memberships,
  activeTenantId,
}: {
  memberships: TenantMembership[];
  activeTenantId: string;
}) {
  const active = memberships.find((m) => m.tenantId === activeTenantId);
  return (
    <form action={switchTenant} className="flex items-center gap-2">
      <label htmlFor="tenant-switcher" className="sr-only">
        Organisation
      </label>
      <select
        id="tenant-switcher"
        name="tenantId"
        defaultValue={activeTenantId}
        onChange={(e) => e.currentTarget.form?.requestSubmit()}
        className="bg-background h-9 rounded-md border px-2 text-sm"
      >
        {memberships.map((m) => (
          <option key={m.tenantId} value={m.tenantId}>
            {m.tenantName}
          </option>
        ))}
      </select>
      {active && (
        <span className="text-muted-foreground text-xs" data-testid="active-role">
          {ROLE_LABELS[active.role]}
        </span>
      )}
      <noscript>
        <button type="submit" className="text-sm underline">
          Switch
        </button>
      </noscript>
    </form>
  );
}
