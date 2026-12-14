-- Tenant isolation, least-privilege grants and the append-only audit log (ADR-003, ADR-012).
--
-- The API connects as finops_app, which owns nothing and has no BYPASSRLS. Every request runs in a
-- transaction that sets app.user_id and app.tenant_id (see withContext in src/context.ts). With no
-- context set, the policies below return no rows. RLS is ENABLEd, not FORCEd: the migration role owns
-- the tables, and the few SECURITY DEFINER helpers here rely on running as that owner.

-- Runtime role. Locally deploy/postgres/init creates it with LOGIN; elsewhere it is provisioned by infra.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'finops_app') THEN
    CREATE ROLE finops_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;
--> statement-breakpoint
CREATE SCHEMA IF NOT EXISTS app;
--> statement-breakpoint
REVOKE ALL ON SCHEMA app FROM PUBLIC;
--> statement-breakpoint
GRANT USAGE ON SCHEMA app TO finops_app;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO finops_app;
--> statement-breakpoint

-- Request context ------------------------------------------------------------------------------
CREATE FUNCTION app.current_user_id() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;
--> statement-breakpoint
CREATE FUNCTION app.current_tenant_id() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;
--> statement-breakpoint

-- The current user's role in a tenant, or NULL. Runs as the table owner so policies can call it
-- without recursing into the memberships policy. Only ever reveals the caller's own membership.
CREATE FUNCTION app.current_role_in(p_tenant uuid) RETURNS public.member_role
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT m.role FROM public.memberships m
    WHERE m.tenant_id = p_tenant AND m.user_id = app.current_user_id()
  $$;
--> statement-breakpoint

-- Policies -------------------------------------------------------------------------------------
ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenants_read_own ON public.tenants FOR SELECT TO finops_app
  USING (app.current_role_in(id) IS NOT NULL);
--> statement-breakpoint

ALTER TABLE public.memberships ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Your own memberships (for the tenant switcher) and, inside a tenant you belong to, its members.
CREATE POLICY memberships_read ON public.memberships FOR SELECT TO finops_app
  USING (
    user_id = app.current_user_id()
    OR (tenant_id = app.current_tenant_id() AND app.current_role_in(tenant_id) IS NOT NULL)
  );
--> statement-breakpoint

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Yourself, and the members of the current tenant (the memberships policy already requires that
-- you belong to it).
CREATE POLICY users_read ON public.users FOR SELECT TO finops_app
  USING (
    id = app.current_user_id()
    OR EXISTS (
      SELECT 1 FROM public.memberships m
      WHERE m.user_id = users.id AND m.tenant_id = app.current_tenant_id()
    )
  );
--> statement-breakpoint

ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Tenant events only into a tenant you belong to; user-level events (tenant_id NULL) only as yourself.
CREATE POLICY audit_log_insert ON public.audit_log FOR INSERT TO finops_app
  WITH CHECK (
    (tenant_id IS NOT NULL
      AND tenant_id = app.current_tenant_id()
      AND app.current_role_in(tenant_id) IS NOT NULL)
    OR (tenant_id IS NULL AND actor_user_id IS NOT DISTINCT FROM app.current_user_id())
  );
--> statement-breakpoint
CREATE POLICY audit_log_read ON public.audit_log FOR SELECT TO finops_app
  USING (
    tenant_id = app.current_tenant_id()
    AND app.current_role_in(tenant_id) IN ('owner', 'admin')
  );
--> statement-breakpoint

-- Append-only audit log: rejected for every role, including the owner.
CREATE FUNCTION app.reject_audit_change() RETURNS trigger
  LANGUAGE plpgsql
  AS $$ BEGIN RAISE EXCEPTION 'audit_log is append-only' USING ERRCODE = '42501'; END $$;
--> statement-breakpoint
CREATE TRIGGER audit_log_no_update_delete BEFORE UPDATE OR DELETE ON public.audit_log
  FOR EACH ROW EXECUTE FUNCTION app.reject_audit_change();
--> statement-breakpoint
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON public.audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION app.reject_audit_change();
--> statement-breakpoint

-- Narrow privileged operations -----------------------------------------------------------------
-- Called after the API has verified an access token: find or create the user for (issuer, subject).
CREATE FUNCTION app.resolve_oidc_user(
  p_issuer text, p_subject text, p_email text, p_display_name text
) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
  DECLARE v_id uuid;
  BEGIN
    INSERT INTO public.users AS u (oidc_issuer, oidc_subject, email, display_name)
    VALUES (p_issuer, p_subject, p_email, p_display_name)
    ON CONFLICT (oidc_issuer, oidc_subject) DO UPDATE
      SET email = EXCLUDED.email, display_name = EXCLUDED.display_name, last_seen_at = now()
    RETURNING u.id INTO v_id;
    RETURN v_id;
  END
  $$;
--> statement-breakpoint
-- Creates a tenant with the calling user as its Owner, in one step.
CREATE FUNCTION app.create_tenant(p_name text, p_slug text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_user uuid := app.current_user_id();
    v_id uuid;
  BEGIN
    IF v_user IS NULL THEN
      RAISE EXCEPTION 'no user in context' USING ERRCODE = '42501';
    END IF;
    INSERT INTO public.tenants (name, slug) VALUES (p_name, p_slug) RETURNING id INTO v_id;
    INSERT INTO public.memberships (tenant_id, user_id, role) VALUES (v_id, v_user, 'owner');
    RETURN v_id;
  END
  $$;
--> statement-breakpoint

-- Grants (deny by default) ---------------------------------------------------------------------
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app.current_user_id(),
  app.current_tenant_id(),
  app.current_role_in(uuid),
  app.resolve_oidc_user(text, text, text, text),
  app.create_tenant(text, text)
TO finops_app;
--> statement-breakpoint
GRANT SELECT ON public.tenants, public.memberships, public.users TO finops_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON public.audit_log TO finops_app;
