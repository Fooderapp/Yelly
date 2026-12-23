/**
 * Yelly multi-tenancy — database layer.
 *
 * Every content table gets a `tenant_id` column. Isolation is enforced by
 * Postgres itself, not by application code:
 *
 *   - The server talks to PostgREST with the service key plus an
 *     `x-tenant-id` header. A PostgREST pre-request hook switches such
 *     requests from `service_role` (which bypasses RLS) to the
 *     `tenant_scoped` role (which does not).
 *   - A RESTRICTIVE policy on every tenant table then limits every role
 *     to the current tenant, on top of Ycode's own permissive policies.
 *   - `tenant_id` defaults to the current tenant, so inserts written
 *     without it (all of upstream Ycode's) land in the right tenant.
 *
 * `yelly_apply_tenancy()` is idempotent. It is run by our migration and
 * must be run again after merging upstream Ycode releases that add tables
 * (`npm run tenancy:apply`), so new tables are covered too.
 */

/** Tables that stay global (not per tenant). */
export const GLOBAL_TABLES = [
  'migrations',
  'migrations_lock',
  'tenants',
  'agencies', // groups tenants; read only by the service role
  'yelly_account_tokens', // account-wide AI connector tokens
  'yelly_uptime', // last uptime check of each site
  'mcp_oauth_clients', // RFC 7591 client registrations are anonymous
];

/**
 * Unique indexes that must become unique per tenant, as
 * [index name, columns/expression list without tenant_id, WHERE clause].
 */
export const PER_TENANT_UNIQUE_INDEXES: Array<[string, string, string]> = [
  ['settings_key_unique', 'key', ''],
  ['app_settings_app_id_key_unique', 'app_id, key', ''],
  ['locales_code_is_published_unique', 'code, is_published', ''],
  [
    'translations_locale_id_source_type_source_id_content_key_is_pub',
    'locale_id, source_type, source_id, content_key, is_published',
    '',
  ],
  [
    'pages_slug_is_published_folder_unique',
    "slug, is_published, COALESCE(page_folder_id, '00000000-0000-0000-0000-000000000000'::uuid), COALESCE(error_page, 0)",
    'WHERE deleted_at IS NULL AND is_dynamic = false',
  ],
];

export const TENANCY_SQL = `
-- Tenants -------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  name text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;
-- The starter template: Ycode's own migrations seed a homepage, error pages,
-- a default locale and settings. They belong to this inactive tenant, and
-- every new tenant starts from a copy of them.
INSERT INTO public.tenants (id, slug, name, status)
VALUES ('00000000-0000-0000-0000-000000000000', 'template', 'Starter template', 'suspended')
ON CONFLICT (id) DO NOTHING;
-- No policies: only service_role (bypass) and postgres can read tenants.
REVOKE ALL ON public.tenants FROM anon, authenticated;

-- Role used for tenant-scoped server requests -----------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tenant_scoped') THEN
    CREATE ROLE tenant_scoped NOLOGIN NOINHERIT NOBYPASSRLS;
  END IF;
END $$;
GRANT tenant_scoped TO service_role;
GRANT USAGE ON SCHEMA public TO tenant_scoped;
GRANT USAGE ON SCHEMA auth TO tenant_scoped;

-- Current tenant ------------------------------------------------------------
-- authenticated (browser JWT): the tenant in the user's app_metadata only,
--   so a logged-in user can never pick another tenant with a header.
-- everyone else: the x-tenant-id request header (set by our server for
--   tenant_scoped; for anon it only ever exposes published rows), then the
--   app.tenant_id setting (direct database connections).
CREATE OR REPLACE FUNCTION public.yelly_current_tenant() RETURNS uuid
LANGUAGE plpgsql STABLE AS $fn$
DECLARE
  claims jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  raw text;
BEGIN
  IF claims ->> 'role' = 'authenticated' THEN
    raw := claims -> 'app_metadata' ->> 'tenant_id';
  ELSE
    raw := coalesce(
      nullif(current_setting('request.headers', true), '')::json ->> 'x-tenant-id',
      current_setting('app.tenant_id', true)
    );
  END IF;
  IF raw IS NULL OR raw !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN NULL;
  END IF;
  RETURN raw::uuid;
END
$fn$;
GRANT EXECUTE ON FUNCTION public.yelly_current_tenant() TO anon, authenticated, service_role, tenant_scoped;

-- PostgREST pre-request hook -----------------------------------------------
-- Runs at the start of every PostgREST request, after the JWT role is set.
-- A service_role request that names a tenant is demoted to tenant_scoped.
CREATE OR REPLACE FUNCTION public.yelly_pre_request() RETURNS void
LANGUAGE plpgsql AS $fn$
DECLARE
  hdr text := nullif(current_setting('request.headers', true), '')::json ->> 'x-tenant-id';
  tid uuid;
BEGIN
  IF hdr IS NULL OR current_user <> 'service_role' THEN
    RETURN;
  END IF;
  tid := public.yelly_current_tenant();
  IF tid IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.tenants WHERE id = tid AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'Unknown or inactive tenant' USING ERRCODE = '42501';
  END IF;
  SET LOCAL ROLE tenant_scoped;
END
$fn$;
GRANT EXECUTE ON FUNCTION public.yelly_pre_request() TO anon, authenticated, service_role;

-- Applies tenancy to every non-global table in public. Idempotent. ---------
-- SECURITY DEFINER: altering tables needs their owner, and the platform runs
-- this through PostgREST as service_role after merging upstream releases.
CREATE OR REPLACE FUNCTION public.yelly_apply_tenancy(global_tables text[]) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  t record;
  n integer := 0;
BEGIN
  FOR t IN
    SELECT c.relname FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
    WHERE ns.nspname = 'public' AND c.relkind = 'r' AND NOT (c.relname = ANY (global_tables))
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = t.relname AND column_name = 'tenant_id'
    ) THEN
      EXECUTE format('ALTER TABLE public.%I ADD COLUMN tenant_id uuid REFERENCES public.tenants(id) ON DELETE CASCADE', t.relname);
      -- Rows that predate tenancy become the starter template.
      EXECUTE format('UPDATE public.%I SET tenant_id = %L WHERE tenant_id IS NULL', t.relname, '00000000-0000-0000-0000-000000000000');
      EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON public.%I (tenant_id)', t.relname || '_tenant_id_idx', t.relname);
    END IF;
    EXECUTE format('ALTER TABLE public.%I ALTER COLUMN tenant_id SET DEFAULT public.yelly_current_tenant()', t.relname);
    -- No tenant = refused, so a write that forgot its tenant fails loudly.
    EXECUTE format('ALTER TABLE public.%I ALTER COLUMN tenant_id SET NOT NULL', t.relname);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.relname);
    EXECUTE format('DROP POLICY IF EXISTS yelly_tenant_isolation ON public.%I', t.relname);
    EXECUTE format(
      'CREATE POLICY yelly_tenant_isolation ON public.%I AS RESTRICTIVE FOR ALL TO public '
      'USING (tenant_id = public.yelly_current_tenant()) '
      'WITH CHECK (tenant_id = public.yelly_current_tenant())', t.relname);
    EXECUTE format('DROP POLICY IF EXISTS yelly_tenant_access ON public.%I', t.relname);
    EXECUTE format(
      'CREATE POLICY yelly_tenant_access ON public.%I AS PERMISSIVE FOR ALL TO tenant_scoped '
      'USING (true) WITH CHECK (true)', t.relname);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO tenant_scoped', t.relname);
    n := n + 1;
  END LOOP;
  -- MCP OAuth client registrations are shared by all tenants (RFC 7591
  -- registration is anonymous). Tenants may read and register them, but not
  -- delete: upstream's orphan cleanup would otherwise remove clients that
  -- only other tenants' tokens use.
  IF to_regclass('public.mcp_oauth_clients') IS NOT NULL THEN
    EXECUTE 'GRANT SELECT, INSERT ON public.mcp_oauth_clients TO tenant_scoped';
    EXECUTE 'DROP POLICY IF EXISTS yelly_tenant_access ON public.mcp_oauth_clients';
    EXECUTE 'CREATE POLICY yelly_tenant_access ON public.mcp_oauth_clients AS PERMISSIVE '
      'FOR ALL TO tenant_scoped USING (true) WITH CHECK (true)';
  END IF;
  EXECUTE 'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO tenant_scoped';
  EXECUTE 'GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO tenant_scoped';
  -- ...except the platform-level ones.
  FOR t IN
    SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
    WHERE ns.nspname = 'public' AND p.proname IN ('yelly_create_tenant', 'yelly_apply_tenancy')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, tenant_scoped', t.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', t.sig);
  END LOOP;
  RETURN n;
END
$fn$;

-- Creates a tenant and gives it a copy of the starter content ------------
-- Each new tenant gets a copy of the starter template's rows with fresh ids,
-- since primary keys are global.
CREATE OR REPLACE FUNCTION public.yelly_create_tenant(p_slug text, p_name text) RETURNS uuid
LANGUAGE plpgsql AS $fn$
DECLARE
  tid uuid;
  tpl constant uuid := '00000000-0000-0000-0000-000000000000';
BEGIN
  INSERT INTO public.tenants (slug, name) VALUES (p_slug, p_name) RETURNING id INTO tid;

  CREATE TEMP TABLE IF NOT EXISTS yelly_id_map (old_id uuid PRIMARY KEY, new_id uuid NOT NULL) ON COMMIT DROP;
  -- Supabase loads pg-safeupdate for API requests: no DELETE without WHERE.
  TRUNCATE yelly_id_map;
  INSERT INTO yelly_id_map
    SELECT DISTINCT id, gen_random_uuid() FROM (
      SELECT id FROM public.page_folders WHERE tenant_id = tpl
      UNION SELECT id FROM public.pages WHERE tenant_id = tpl
      UNION SELECT id FROM public.page_layers WHERE tenant_id = tpl
      UNION SELECT id FROM public.locales WHERE tenant_id = tpl
    ) s;

  INSERT INTO public.locales
    SELECT (jsonb_populate_record(NULL::public.locales, to_jsonb(r)
      || jsonb_build_object('id', m.new_id, 'tenant_id', tid))).*
    FROM public.locales r JOIN yelly_id_map m ON m.old_id = r.id WHERE r.tenant_id = tpl;

  INSERT INTO public.page_folders
    SELECT (jsonb_populate_record(NULL::public.page_folders, to_jsonb(r)
      || jsonb_build_object('id', m.new_id, 'tenant_id', tid,
           'page_folder_id', (SELECT new_id FROM yelly_id_map WHERE old_id = r.page_folder_id)))).*
    FROM public.page_folders r JOIN yelly_id_map m ON m.old_id = r.id WHERE r.tenant_id = tpl
    ORDER BY r.page_folder_id NULLS FIRST;

  INSERT INTO public.pages
    SELECT (jsonb_populate_record(NULL::public.pages, to_jsonb(r)
      || jsonb_build_object('id', m.new_id, 'tenant_id', tid,
           'page_folder_id', (SELECT new_id FROM yelly_id_map WHERE old_id = r.page_folder_id)))).*
    FROM public.pages r JOIN yelly_id_map m ON m.old_id = r.id WHERE r.tenant_id = tpl;

  INSERT INTO public.page_layers
    SELECT (jsonb_populate_record(NULL::public.page_layers, to_jsonb(r)
      || jsonb_build_object('id', m.new_id, 'tenant_id', tid,
           'page_id', (SELECT new_id FROM yelly_id_map WHERE old_id = r.page_id)))).*
    FROM public.page_layers r JOIN yelly_id_map m ON m.old_id = r.id WHERE r.tenant_id = tpl;

  INSERT INTO public.settings
    SELECT (jsonb_populate_record(NULL::public.settings, to_jsonb(r)
      || jsonb_build_object('id', gen_random_uuid(), 'tenant_id', tid))).*
    FROM public.settings r WHERE r.tenant_id = tpl;

  RETURN tid;
END
$fn$;
REVOKE ALL ON FUNCTION public.yelly_create_tenant(text, text) FROM PUBLIC, anon, authenticated, tenant_scoped;
GRANT EXECUTE ON FUNCTION public.yelly_create_tenant(text, text) TO service_role;
`;
