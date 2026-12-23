import type { Knex } from 'knex';

/**
 * Yelly: sites can be deleted (kept, but closed; see tenancy/site-status.ts),
 * and the uptime check remembers each site's last state. yelly_uptime is
 * global like `tenants`: only the service role reads it.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE public.tenants DROP CONSTRAINT IF EXISTS tenants_status_check;
    ALTER TABLE public.tenants
      ADD CONSTRAINT tenants_status_check CHECK (status IN ('active', 'suspended', 'deleted'));

    CREATE TABLE IF NOT EXISTS public.yelly_uptime (
      tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE,
      url text NOT NULL,
      up boolean NOT NULL DEFAULT true,
      failures integer NOT NULL DEFAULT 0,
      reason text,
      down_since timestamptz,
      alerted boolean NOT NULL DEFAULT false,
      checked_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE public.yelly_uptime ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON public.yelly_uptime FROM anon, authenticated, tenant_scoped;
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    DROP TABLE IF EXISTS public.yelly_uptime;
    UPDATE public.tenants SET status = 'suspended' WHERE status = 'deleted';
    ALTER TABLE public.tenants DROP CONSTRAINT IF EXISTS tenants_status_check;
    ALTER TABLE public.tenants
      ADD CONSTRAINT tenants_status_check CHECK (status IN ('active', 'suspended'));
  `);
}
