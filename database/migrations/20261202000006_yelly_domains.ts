import type { Knex } from 'knex';

import { GLOBAL_TABLES } from '../../tenancy/tenancy-sql';

/**
 * Yelly: custom domains of a site (Cloudflare for SaaS custom hostnames).
 * Per tenant like every content table; a hostname is unique across all
 * tenants, so one domain can only ever serve one site.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE IF NOT EXISTS public.yelly_domains (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      hostname text NOT NULL CHECK (hostname = lower(hostname) AND char_length(hostname) BETWEEN 3 AND 253),
      cf_id text,
      status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'error')),
      cf_status text,
      ssl_status text,
      verification jsonb NOT NULL DEFAULT '{}'::jsonb,
      error text,
      is_primary boolean NOT NULL DEFAULT false,
      redirect_to text,
      checked_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS yelly_domains_hostname_key ON public.yelly_domains (hostname);
  `);
  await knex.raw('SELECT public.yelly_apply_tenancy(?::text[])', [GLOBAL_TABLES]);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw('DROP TABLE IF EXISTS public.yelly_domains');
}
