import type { Knex } from 'knex';

import { GLOBAL_TABLES, PER_TENANT_UNIQUE_INDEXES, TENANCY_SQL } from '../../tenancy/tenancy-sql';

/**
 * Yelly: multi-tenancy (see tenancy/tenancy-sql.ts).
 *
 * Adds the tenants table, a tenant_id column + restrictive RLS policy on every
 * content table, per-tenant unique indexes, and the PostgREST pre-request hook
 * that demotes tenant-scoped service requests to the tenant_scoped role.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(TENANCY_SQL);
  await knex.raw('SELECT public.yelly_apply_tenancy(?::text[])', [GLOBAL_TABLES]);

  for (const [name, columns, where] of PER_TENANT_UNIQUE_INDEXES) {
    const table = await knex.raw(
      'SELECT tablename FROM pg_indexes WHERE schemaname = ? AND indexname = ?',
      ['public', name]
    );
    const tableName: string | undefined = table.rows[0]?.tablename;
    if (!tableName) continue;
    // Constraints (from knex .unique()) and plain unique indexes both exist.
    await knex.raw(`ALTER TABLE public.?? DROP CONSTRAINT IF EXISTS ??`, [tableName, name]);
    await knex.raw(`DROP INDEX IF EXISTS public.??`, [name]);
    await knex.raw(`CREATE UNIQUE INDEX ?? ON public.?? (tenant_id, ${columns}) ${where}`, [name, tableName]);
  }

  // Register the pre-request hook with PostgREST. Supabase exposes PostgREST
  // through the `authenticator` role; skip quietly where it does not exist.
  await knex.raw(`
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticator') THEN
        ALTER ROLE authenticator SET pgrst.db_pre_request = 'public.yelly_pre_request';
        NOTIFY pgrst, 'reload config';
      END IF;
    END $$;
  `);
}

export async function down(): Promise<void> {
  // Tenancy is not reversible without losing which row belongs to whom.
  throw new Error('yelly_tenancy cannot be rolled back');
}
