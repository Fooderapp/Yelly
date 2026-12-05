import type { Knex } from 'knex';

/**
 * Yelly: account-wide AI connector tokens. One token belongs to a person (not
 * a site) and reaches every site that person can open; it remembers the site
 * the connector is working on (active_tenant_id). Global like `tenants`: only
 * the service role reads it. Only a hash of the token is stored.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE IF NOT EXISTS public.yelly_account_tokens (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      name text NOT NULL DEFAULT 'AI connector',
      token_hash text NOT NULL UNIQUE,
      token_hint text NOT NULL,
      active_tenant_id uuid REFERENCES public.tenants(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      last_used_at timestamptz,
      revoked_at timestamptz
    );
    CREATE INDEX IF NOT EXISTS yelly_account_tokens_user_idx ON public.yelly_account_tokens (user_id);
    ALTER TABLE public.yelly_account_tokens ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON public.yelly_account_tokens FROM anon, authenticated;
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw('DROP TABLE IF EXISTS public.yelly_account_tokens');
}
