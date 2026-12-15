-- Access to ingestion runs (ADR-012 pattern) and the worker's own least-privilege role (ADR-020).
--
-- finops_app (API): members of the current tenant read runs; Owners/Admins may only request a
-- manual run, queued, as themselves, for a connection of the current tenant.
ALTER TABLE public.ingestion_runs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY ingestion_runs_read ON public.ingestion_runs FOR SELECT TO finops_app
  USING (tenant_id = app.current_tenant_id() AND app.current_role_in(tenant_id) IS NOT NULL);
--> statement-breakpoint
CREATE POLICY ingestion_runs_request ON public.ingestion_runs FOR INSERT TO finops_app
  WITH CHECK (
    tenant_id = app.current_tenant_id()
    AND app.current_role_in(tenant_id) IN ('owner', 'admin')
    AND trigger = 'manual'
    AND status = 'queued'
    AND requested_by = app.current_user_id()
    AND EXISTS (
      SELECT 1 FROM public.cloud_connections c
      WHERE c.id = connection_id AND c.tenant_id = ingestion_runs.tenant_id
    )
  );
--> statement-breakpoint
GRANT SELECT, INSERT ON public.ingestion_runs TO finops_app;
--> statement-breakpoint

-- finops_worker: the background worker syncs every tenant's connections, so its policies are not
-- tenant-scoped; instead it gets only the tables and columns ingestion needs. No BYPASSRLS, no
-- access to users, memberships, tenants or the audit log. Login and password are set outside
-- migrations (`pnpm db:seed` locally and in CI, infrastructure elsewhere).
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'finops_worker') THEN
    CREATE ROLE finops_worker NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO finops_worker;
--> statement-breakpoint
CREATE POLICY cloud_connections_worker_read ON public.cloud_connections FOR SELECT TO finops_worker
  USING (true);
--> statement-breakpoint
CREATE POLICY cloud_connections_worker_update ON public.cloud_connections FOR UPDATE TO finops_worker
  USING (true) WITH CHECK (true);
--> statement-breakpoint
GRANT SELECT ON public.cloud_connections TO finops_worker;
--> statement-breakpoint
GRANT UPDATE (status, last_error, last_checked_at, last_sync_at, updated_at)
  ON public.cloud_connections TO finops_worker;
--> statement-breakpoint
CREATE POLICY ingestion_runs_worker_read ON public.ingestion_runs FOR SELECT TO finops_worker
  USING (true);
--> statement-breakpoint
CREATE POLICY ingestion_runs_worker_insert ON public.ingestion_runs FOR INSERT TO finops_worker
  WITH CHECK (
    trigger = 'schedule'
    AND EXISTS (
      SELECT 1 FROM public.cloud_connections c
      WHERE c.id = connection_id AND c.tenant_id = ingestion_runs.tenant_id
    )
  );
--> statement-breakpoint
CREATE POLICY ingestion_runs_worker_update ON public.ingestion_runs FOR UPDATE TO finops_worker
  USING (true) WITH CHECK (true);
--> statement-breakpoint
GRANT SELECT, INSERT ON public.ingestion_runs TO finops_worker;
--> statement-breakpoint
GRANT UPDATE (status, source, periods, rows_loaded, attempts, error, started_at, finished_at)
  ON public.ingestion_runs TO finops_worker;
