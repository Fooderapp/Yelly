import type { Knex } from 'knex';

/**
 * Yelly agencies: one account (and later one subscription) that owns many
 * client sites. A site is still a tenant, isolated exactly as before; the
 * agency only groups them. Like `tenants`, this table is global and only the
 * service role reads it (who may see which site is decided in code, from the
 * user's app_metadata; see tenancy/memberships.ts).
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE IF NOT EXISTS public.agencies (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
      name text NOT NULL,
      status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
      site_limit integer NOT NULL DEFAULT 10 CHECK (site_limit >= 0),
      settings jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE public.agencies ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON public.agencies FROM anon, authenticated;

    ALTER TABLE public.tenants
      ADD COLUMN IF NOT EXISTS agency_id uuid REFERENCES public.agencies(id) ON DELETE SET NULL;
    CREATE INDEX IF NOT EXISTS tenants_agency_id_idx ON public.tenants (agency_id);
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE public.tenants DROP COLUMN IF EXISTS agency_id;
    DROP TABLE IF EXISTS public.agencies;
  `);
}
