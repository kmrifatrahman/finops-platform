-- Record every deleted connection so the worker can purge its analytics data (ADR-020).
--
-- The trigger function is SECURITY DEFINER (owned by the migration role, which owns the table and
-- is not subject to its RLS), so the API role needs no rights on connection_purges at all. A fixed
-- search_path keeps the definer function safe from objects created in other schemas.
CREATE FUNCTION app.record_connection_purge() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  INSERT INTO public.connection_purges (connection_id, tenant_id)
  VALUES (OLD.id, OLD.tenant_id)
  ON CONFLICT (connection_id) DO NOTHING;
  RETURN OLD;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.record_connection_purge() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER cloud_connections_record_purge AFTER DELETE ON public.cloud_connections
  FOR EACH ROW EXECUTE FUNCTION app.record_connection_purge();
--> statement-breakpoint
ALTER TABLE public.connection_purges ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- finops_worker reads pending purges and marks them done; nothing else. finops_app: no access.
CREATE POLICY connection_purges_worker_read ON public.connection_purges FOR SELECT TO finops_worker
  USING (true);
--> statement-breakpoint
CREATE POLICY connection_purges_worker_update ON public.connection_purges FOR UPDATE TO finops_worker
  USING (true) WITH CHECK (true);
--> statement-breakpoint
GRANT SELECT ON public.connection_purges TO finops_worker;
--> statement-breakpoint
GRANT UPDATE (purged_at) ON public.connection_purges TO finops_worker;
