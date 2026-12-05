-- Tenant isolation test. Emulates PostgREST: each request is one
-- transaction on a connection as `authenticator`, with the JWT role set,
-- the request headers in `request.headers`, and the pre-request hook run.
-- Run with tenancy/test/run-db-test.sh; any failed assertion stops it.
\set ON_ERROR_STOP 1
\set QUIET 1
\pset tuples_only on

\c ycode postgres
SELECT public.yelly_create_tenant('alpha', 'Alpha') AS a \gset
SELECT public.yelly_create_tenant('beta', 'Beta') AS b \gset
SELECT public.yelly_create_tenant('gamma', 'Gamma') AS g \gset
UPDATE tenants SET status = 'suspended' WHERE slug = 'gamma';

\c ycode authenticator
SELECT set_config('yelly.a', :'a', false), set_config('yelly.b', :'b', false), set_config('yelly.g', :'g', false) \gset

\ir helpers.sql

\echo 1. starter content was copied into each tenant
BEGIN; SELECT pg_temp.req('service_role', current_setting('yelly.a'));
DO $$ BEGIN
  ASSERT current_user = 'tenant_scoped', 'service request was not demoted';
  ASSERT (SELECT count(*) FROM pages) = 7, 'alpha should see exactly its 7 starter pages';
  ASSERT (SELECT count(*) FROM page_layers) = 7, 'alpha should see exactly its 7 starter layers';
  ASSERT (SELECT count(*) FROM locales) = 1, 'alpha should see exactly 1 locale';
END $$;
INSERT INTO pages (id, name, slug, is_published) VALUES (gen_random_uuid(), 'A only', 'shared-slug', false);
INSERT INTO settings (key, value) VALUES ('site_name', '"Alpha"')
  ON CONFLICT (tenant_id, key) DO UPDATE SET value = excluded.value;
COMMIT;

\echo 2. the same slug and setting key can exist in another tenant
BEGIN; SELECT pg_temp.req('service_role', current_setting('yelly.b'));
INSERT INTO pages (id, name, slug, is_published) VALUES (gen_random_uuid(), 'B only', 'shared-slug', false);
INSERT INTO pages (id, name, slug, is_published) VALUES (gen_random_uuid(), 'B live', 'b-live', true);
INSERT INTO settings (key, value) VALUES ('site_name', '"Beta"')
  ON CONFLICT (tenant_id, key) DO UPDATE SET value = excluded.value;
DO $$ BEGIN
  ASSERT NOT EXISTS (SELECT 1 FROM pages WHERE name = 'A only'), 'beta sees an alpha page';
  ASSERT (SELECT value::text FROM settings WHERE key = 'site_name') = '"Beta"', 'beta sees the wrong setting';
END $$;
COMMIT;

\echo 3. updates, deletes and inserts never reach another tenant
BEGIN; SELECT pg_temp.req('service_role', current_setting('yelly.b'));
DO $$ DECLARE n int; mine int; BEGIN
  UPDATE pages SET name = name || '!'; GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 9, format('beta updated %s pages, expected its own 9', n);
  SELECT count(*) INTO mine FROM settings;
  DELETE FROM settings; GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = mine, format('beta deleted %s settings, expected its own %s', n, mine);
  BEGIN
    INSERT INTO pages (id, name, slug, is_published, tenant_id)
    VALUES (gen_random_uuid(), 'evil', 'evil', false, current_setting('yelly.a')::uuid);
    RAISE EXCEPTION 'beta inserted a row into alpha';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE pages SET tenant_id = current_setting('yelly.a')::uuid;
    RAISE EXCEPTION 'beta moved its rows into alpha';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
ROLLBACK;

\echo 4. suspended, unknown, malformed and template tenants are refused
SELECT pg_temp.refused(current_setting('yelly.g'));
SELECT pg_temp.refused('dddddddd-0000-4000-8000-000000000000');
SELECT pg_temp.refused('x'' or 1=1 --');
SELECT pg_temp.refused('00000000-0000-0000-0000-000000000000');

\echo 5. a signed-in user only ever gets the tenant from their JWT
BEGIN;
SELECT pg_temp.req('authenticated', current_setting('yelly.b'), jsonb_build_object(
  'role', 'authenticated', 'sub', gen_random_uuid(),
  'app_metadata', jsonb_build_object('tenant_id', current_setting('yelly.a'))));
DO $$ BEGIN
  ASSERT NOT EXISTS (SELECT 1 FROM pages WHERE name LIKE 'B %'), 'alpha user read beta pages via header';
  ASSERT EXISTS (SELECT 1 FROM pages WHERE name = 'A only'), 'alpha user cannot read own pages';
END $$;
ROLLBACK;
BEGIN;
SELECT pg_temp.req('authenticated', NULL, jsonb_build_object('role', 'authenticated', 'sub', gen_random_uuid()));
DO $$ BEGIN ASSERT (SELECT count(*) FROM pages) = 0, 'user without tenant sees pages'; END $$;
ROLLBACK;

\echo 6. anonymous requests see published rows of the named tenant only
BEGIN; SELECT pg_temp.req('anon', current_setting('yelly.b'));
DO $$ BEGIN
  ASSERT (SELECT count(*) FROM pages WHERE NOT is_published) = 0, 'anon sees drafts';
  ASSERT EXISTS (SELECT 1 FROM pages WHERE name = 'B live'), 'anon cannot see beta published page';
  ASSERT NOT EXISTS (SELECT 1 FROM pages WHERE tenant_id <> current_setting('yelly.b')::uuid), 'anon sees other tenants';
END $$;
ROLLBACK;
BEGIN; SELECT pg_temp.req('anon', NULL);
DO $$ BEGIN ASSERT (SELECT count(*) FROM pages) = 0, 'anon without tenant sees pages'; END $$;
ROLLBACK;

\echo 7. tenants cannot read the tenant list or create tenants
BEGIN; SELECT pg_temp.req('service_role', current_setting('yelly.a'));
DO $$ BEGIN
  BEGIN PERFORM count(*) FROM tenants; RAISE EXCEPTION 'tenant read the tenants table';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.yelly_create_tenant('evil', 'Evil'); RAISE EXCEPTION 'tenant created a tenant';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
ROLLBACK;

\echo 8. the platform (service key, no tenant header) still sees everything
BEGIN; SELECT pg_temp.req('service_role', NULL);
DO $$ BEGIN
  ASSERT current_user = 'service_role', 'platform request was demoted';
  ASSERT (SELECT count(DISTINCT tenant_id) FROM pages) = 4, 'platform should see template + 3 tenants';
END $$;
ROLLBACK;

\echo 9. a write that forgot its tenant fails instead of landing nowhere
\c ycode postgres
DO $$ BEGIN
  BEGIN INSERT INTO settings (key, value) VALUES ('orphan', '1'); RAISE EXCEPTION 'orphan row accepted';
  EXCEPTION WHEN not_null_violation THEN NULL; END;
END $$;

\echo 10. re-applying tenancy covers a table added later, as service_role
SET client_min_messages = warning;
CREATE TABLE public.added_by_upstream (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), note text);
GRANT ALL ON public.added_by_upstream TO service_role;
\c ycode authenticator
\ir helpers.sql
BEGIN; SELECT pg_temp.req('service_role', NULL);
SET LOCAL client_min_messages = warning;
SELECT public.yelly_apply_tenancy(ARRAY['migrations', 'migrations_lock', 'tenants', 'agencies', 'yelly_account_tokens', 'mcp_oauth_clients']);
COMMIT;
SELECT set_config('yelly.a', :'a', false), set_config('yelly.b', :'b', false) \gset
BEGIN; SELECT pg_temp.req('service_role', current_setting('yelly.a'));
INSERT INTO added_by_upstream (note) VALUES ('alpha');
DO $$ BEGIN ASSERT (SELECT tenant_id FROM added_by_upstream) = current_setting('yelly.a')::uuid, 'new table not scoped'; END $$;
COMMIT;

\echo 11. MCP OAuth clients are shared: tenants can read and register, not delete
BEGIN; SELECT pg_temp.req('service_role', NULL);
INSERT INTO mcp_oauth_clients (client_id, client_name, redirect_uris) VALUES ('shared-client', 'Claude', ARRAY['https://claude.ai/cb']);
COMMIT;
BEGIN; SELECT pg_temp.req('service_role', current_setting('yelly.a'));
DO $$ DECLARE n int; BEGIN
  ASSERT EXISTS (SELECT 1 FROM mcp_oauth_clients WHERE client_id = 'shared-client'), 'tenant cannot read shared client';
  INSERT INTO mcp_oauth_clients (client_id, client_name, redirect_uris) VALUES ('alpha-client', 'Cursor', ARRAY[]::text[]);
  BEGIN DELETE FROM mcp_oauth_clients WHERE client_id = 'shared-client'; RAISE EXCEPTION 'tenant deleted a shared client';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
ROLLBACK;

\echo 12. comments stay inside their workspace
BEGIN; SELECT pg_temp.req('service_role', current_setting('yelly.a'));
INSERT INTO yelly_comments (page_id, layer_id, body, author_name) VALUES (gen_random_uuid(), 'l1', 'make it blue', 'Alpha user');
COMMIT;
BEGIN; SELECT pg_temp.req('service_role', current_setting('yelly.b'));
DO $$ BEGIN
  ASSERT NOT EXISTS (SELECT 1 FROM yelly_comments), 'beta sees alpha comments';
END $$;
ROLLBACK;
BEGIN; SELECT pg_temp.req('service_role', current_setting('yelly.a'));
DO $$ BEGIN
  ASSERT (SELECT count(*) FROM yelly_comments) = 1, 'alpha cannot see its comment';
  ASSERT (SELECT tenant_id FROM yelly_comments) = current_setting('yelly.a')::uuid, 'comment not stamped with tenant';
END $$;
ROLLBACK;

\echo 13. agencies are global, and only the service role reads them
BEGIN; SELECT pg_temp.req('service_role', NULL);
INSERT INTO agencies (slug, name) VALUES ('pixel', 'Pixel Agency');
UPDATE tenants SET agency_id = (SELECT id FROM agencies WHERE slug = 'pixel') WHERE id = current_setting('yelly.a')::uuid;
DO $$ BEGIN
  ASSERT NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'agencies' AND column_name = 'tenant_id'), 'agencies got a tenant_id';
END $$;
COMMIT;
BEGIN; SELECT pg_temp.req('service_role', current_setting('yelly.a'));
DO $$ BEGIN
  -- Either refused outright or no rows visible; never readable.
  BEGIN ASSERT NOT EXISTS (SELECT 1 FROM agencies), 'a tenant request can read agencies';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN UPDATE agencies SET site_limit = 999 WHERE slug = 'pixel'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
ROLLBACK;
BEGIN; SELECT pg_temp.req('service_role', NULL);
DO $$ BEGIN
  ASSERT (SELECT site_limit FROM agencies WHERE slug = 'pixel') = 10, 'a tenant request changed an agency';
END $$;
ROLLBACK;

\echo 14. a domain belongs to one site: others can neither see nor claim it
BEGIN; SELECT pg_temp.req('service_role', current_setting('yelly.a'));
INSERT INTO yelly_domains (hostname, is_primary) VALUES ('www.alpha.hu', true);
COMMIT;
BEGIN; SELECT pg_temp.req('service_role', current_setting('yelly.b'));
DO $$ BEGIN
  ASSERT NOT EXISTS (SELECT 1 FROM yelly_domains), 'beta sees alpha domains';
  BEGIN INSERT INTO yelly_domains (hostname) VALUES ('www.alpha.hu'); RAISE EXCEPTION 'beta claimed alpha domain';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  UPDATE yelly_domains SET status = 'active' WHERE hostname = 'www.alpha.hu';
END $$;
ROLLBACK;
BEGIN; SELECT pg_temp.req('service_role', current_setting('yelly.a'));
DO $$ BEGIN
  ASSERT (SELECT status FROM yelly_domains WHERE hostname = 'www.alpha.hu') = 'pending', 'beta changed alpha domain';
  ASSERT (SELECT tenant_id FROM yelly_domains) = current_setting('yelly.a')::uuid, 'domain not stamped with tenant';
END $$;
ROLLBACK;

\echo 15. settings upserts work per tenant (what Ycode does for draft_css / published_css)
BEGIN; SELECT pg_temp.req('service_role', current_setting('yelly.a'));
DO $$ BEGIN
  BEGIN
    INSERT INTO settings (key, value) VALUES ('published_css', '"a1"') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
    RAISE EXCEPTION 'ON CONFLICT (key) unexpectedly works';
  EXCEPTION WHEN invalid_column_reference THEN NULL; END;
  INSERT INTO settings (key, value) VALUES ('published_css', '"a1"') ON CONFLICT (tenant_id, key) DO UPDATE SET value = EXCLUDED.value;
  INSERT INTO settings (key, value) VALUES ('published_css', '"a2"') ON CONFLICT (tenant_id, key) DO UPDATE SET value = EXCLUDED.value;
END $$;
COMMIT;
BEGIN; SELECT pg_temp.req('service_role', current_setting('yelly.b'));
INSERT INTO settings (key, value) VALUES ('published_css', '"b1"') ON CONFLICT (tenant_id, key) DO UPDATE SET value = EXCLUDED.value;
COMMIT;
BEGIN; SELECT pg_temp.req('service_role', current_setting('yelly.a'));
DO $$ BEGIN
  ASSERT (SELECT value #>> '{}' FROM settings WHERE key = 'published_css') = 'a2', 'alpha css wrong';
END $$;
ROLLBACK;
BEGIN; SELECT pg_temp.req('service_role', current_setting('yelly.b'));
DO $$ BEGIN
  ASSERT (SELECT value #>> '{}' FROM settings WHERE key = 'published_css') = 'b1', 'beta css wrong';
END $$;
ROLLBACK;

\echo 16. account connector tokens are global and readable only by the service role
BEGIN; SELECT pg_temp.req('service_role', current_setting('yelly.a'));
DO $$ BEGIN
  ASSERT NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'yelly_account_tokens' AND column_name = 'tenant_id'), 'account tokens got a tenant_id';
  BEGIN ASSERT NOT EXISTS (SELECT 1 FROM yelly_account_tokens), 'a tenant request can read account tokens';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
ROLLBACK;

\echo ALL TENANT ISOLATION CHECKS PASSED
