-- Access to scans and recommendations (ADR-012 pattern, ADR-023).
--
-- scan_runs: same rules as ingestion_runs. Members read; Owners/Admins request a manual scan, queued,
-- as themselves, for a connection of the current tenant; the worker records progress.
ALTER TABLE public.scan_runs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY scan_runs_read ON public.scan_runs FOR SELECT TO finops_app
  USING (tenant_id = app.current_tenant_id() AND app.current_role_in(tenant_id) IS NOT NULL);
--> statement-breakpoint
CREATE POLICY scan_runs_request ON public.scan_runs FOR INSERT TO finops_app
  WITH CHECK (
    tenant_id = app.current_tenant_id()
    AND app.current_role_in(tenant_id) IN ('owner', 'admin')
    AND trigger = 'manual'
    AND status = 'queued'
    AND requested_by = app.current_user_id()
    AND EXISTS (
      SELECT 1 FROM public.cloud_connections c
      WHERE c.id = connection_id AND c.tenant_id = scan_runs.tenant_id
    )
  );
--> statement-breakpoint
GRANT SELECT, INSERT ON public.scan_runs TO finops_app;
--> statement-breakpoint
CREATE POLICY scan_runs_worker_read ON public.scan_runs FOR SELECT TO finops_worker
  USING (true);
--> statement-breakpoint
CREATE POLICY scan_runs_worker_insert ON public.scan_runs FOR INSERT TO finops_worker
  WITH CHECK (
    trigger = 'schedule'
    AND EXISTS (
      SELECT 1 FROM public.cloud_connections c
      WHERE c.id = connection_id AND c.tenant_id = scan_runs.tenant_id
    )
  );
--> statement-breakpoint
CREATE POLICY scan_runs_worker_update ON public.scan_runs FOR UPDATE TO finops_worker
  USING (true) WITH CHECK (true);
--> statement-breakpoint
GRANT SELECT, INSERT ON public.scan_runs TO finops_worker;
--> statement-breakpoint
GRANT UPDATE (status, source, resources_scanned, regions_scanned, checks_run, gaps, error, started_at, finished_at)
  ON public.scan_runs TO finops_worker;
--> statement-breakpoint

-- recommendations: members read. Everyone but Viewers may change the status, as themselves, and
-- nothing else (column grant); "resolved" is only ever set by a scan. The worker writes the content.
ALTER TABLE public.recommendations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY recommendations_read ON public.recommendations FOR SELECT TO finops_app
  USING (tenant_id = app.current_tenant_id() AND app.current_role_in(tenant_id) IS NOT NULL);
--> statement-breakpoint
CREATE POLICY recommendations_decide ON public.recommendations FOR UPDATE TO finops_app
  USING (
    tenant_id = app.current_tenant_id()
    AND app.current_role_in(tenant_id) IN ('owner', 'admin', 'finops_analyst', 'engineer')
  )
  WITH CHECK (
    tenant_id = app.current_tenant_id()
    AND status <> 'resolved'
    AND status_changed_by = app.current_user_id()
  );
--> statement-breakpoint
GRANT SELECT ON public.recommendations TO finops_app;
--> statement-breakpoint
GRANT UPDATE (status, status_note, status_changed_by, status_changed_at, snoozed_until)
  ON public.recommendations TO finops_app;
--> statement-breakpoint
CREATE POLICY recommendations_worker_read ON public.recommendations FOR SELECT TO finops_worker
  USING (true);
--> statement-breakpoint
CREATE POLICY recommendations_worker_insert ON public.recommendations FOR INSERT TO finops_worker
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.cloud_connections c
      WHERE c.id = connection_id AND c.tenant_id = recommendations.tenant_id
    )
  );
--> statement-breakpoint
CREATE POLICY recommendations_worker_update ON public.recommendations FOR UPDATE TO finops_worker
  USING (true) WITH CHECK (true);
--> statement-breakpoint
GRANT SELECT, INSERT ON public.recommendations TO finops_worker;
--> statement-breakpoint
GRANT UPDATE (severity, effort, risk, confidence, title, why, check_applied, steps, command,
    monthly_saving, currency, resource_count, resources, status, status_note, status_changed_by,
    status_changed_at, snoozed_until, last_seen_at)
  ON public.recommendations TO finops_worker;
