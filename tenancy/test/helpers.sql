-- Helpers for isolation.sql, (re)created on every authenticator connection.
-- One emulated PostgREST request (call inside BEGIN ... ROLLBACK/COMMIT).
CREATE OR REPLACE FUNCTION pg_temp.req(p_role text, p_tenant text, p_claims jsonb DEFAULT NULL) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claims', coalesce(p_claims, jsonb_build_object('role', p_role))::text, true);
  PERFORM set_config('request.headers',
    CASE WHEN p_tenant IS NULL THEN '{}' ELSE jsonb_build_object('x-tenant-id', p_tenant)::text END, true);
  EXECUTE format('SET LOCAL ROLE %I', p_role);
  PERFORM public.yelly_pre_request();
END $$;

-- Asserts that a request for this tenant header is refused by the hook.
CREATE OR REPLACE FUNCTION pg_temp.refused(p_tenant text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    PERFORM pg_temp.req('service_role', p_tenant);
  EXCEPTION WHEN insufficient_privilege THEN
    RETURN;
  END;
  RAISE EXCEPTION 'tenant header % was accepted', p_tenant;
END $$;

