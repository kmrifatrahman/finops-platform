-- Tenant isolation for cloud_connections (ADR-012 pattern). Members of the current tenant can read;
-- only Owners and Admins can create, change or delete. tenant_id, provider and external_id are
-- immutable for the app role (column-level UPDATE grant), so a connection can never be moved to
-- another tenant or have its AWS external ID swapped.
ALTER TABLE public.cloud_connections ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY cloud_connections_read ON public.cloud_connections FOR SELECT TO finops_app
  USING (tenant_id = app.current_tenant_id() AND app.current_role_in(tenant_id) IS NOT NULL);
--> statement-breakpoint
CREATE POLICY cloud_connections_insert ON public.cloud_connections FOR INSERT TO finops_app
  WITH CHECK (
    tenant_id = app.current_tenant_id()
    AND app.current_role_in(tenant_id) IN ('owner', 'admin')
    AND created_by = app.current_user_id()
  );
--> statement-breakpoint
CREATE POLICY cloud_connections_update ON public.cloud_connections FOR UPDATE TO finops_app
  USING (tenant_id = app.current_tenant_id() AND app.current_role_in(tenant_id) IN ('owner', 'admin'))
  WITH CHECK (tenant_id = app.current_tenant_id());
--> statement-breakpoint
CREATE POLICY cloud_connections_delete ON public.cloud_connections FOR DELETE TO finops_app
  USING (tenant_id = app.current_tenant_id() AND app.current_role_in(tenant_id) IN ('owner', 'admin'));
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON public.cloud_connections TO finops_app;
--> statement-breakpoint
GRANT UPDATE (name, config, status, last_error, last_checked_at, last_sync_at, updated_at)
  ON public.cloud_connections TO finops_app;
