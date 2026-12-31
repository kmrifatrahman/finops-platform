-- Access to connection checks (ADR-012 pattern, ADR-024). Members of the current tenant read them.
-- Owners/Admins only ask for one, as themselves; the result is written by the worker alone.
ALTER TABLE public.connection_checks ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY connection_checks_read ON public.connection_checks FOR SELECT TO finops_app
  USING (tenant_id = app.current_tenant_id() AND app.current_role_in(tenant_id) IS NOT NULL);
--> statement-breakpoint
CREATE POLICY connection_checks_request ON public.connection_checks FOR INSERT TO finops_app
  WITH CHECK (
    tenant_id = app.current_tenant_id()
    AND app.current_role_in(tenant_id) IN ('owner', 'admin')
    AND status = 'queued'
    AND requested_by = app.current_user_id()
    AND items = '[]'::jsonb
    AND source IS NULL
    AND error IS NULL
    AND finished_at IS NULL
    AND EXISTS (
      SELECT 1 FROM public.cloud_connections c
      WHERE c.id = connection_id AND c.tenant_id = connection_checks.tenant_id
    )
  );
--> statement-breakpoint
CREATE POLICY connection_checks_request_again ON public.connection_checks FOR UPDATE TO finops_app
  USING (tenant_id = app.current_tenant_id() AND app.current_role_in(tenant_id) IN ('owner', 'admin'))
  WITH CHECK (
    tenant_id = app.current_tenant_id()
    AND status = 'queued'
    AND requested_by = app.current_user_id()
  );
--> statement-breakpoint
GRANT SELECT, INSERT ON public.connection_checks TO finops_app;
--> statement-breakpoint
GRANT UPDATE (status, requested_by, requested_at) ON public.connection_checks TO finops_app;
--> statement-breakpoint
CREATE POLICY connection_checks_worker_read ON public.connection_checks FOR SELECT TO finops_worker
  USING (true);
--> statement-breakpoint
CREATE POLICY connection_checks_worker_insert ON public.connection_checks FOR INSERT TO finops_worker
  WITH CHECK (
    requested_by IS NULL
    AND EXISTS (
      SELECT 1 FROM public.cloud_connections c
      WHERE c.id = connection_id AND c.tenant_id = connection_checks.tenant_id
    )
  );
--> statement-breakpoint
CREATE POLICY connection_checks_worker_update ON public.connection_checks FOR UPDATE TO finops_worker
  USING (true) WITH CHECK (true);
--> statement-breakpoint
GRANT SELECT, INSERT ON public.connection_checks TO finops_worker;
--> statement-breakpoint
GRANT UPDATE (status, source, items, error, requested_by, requested_at, finished_at)
  ON public.connection_checks TO finops_worker;
