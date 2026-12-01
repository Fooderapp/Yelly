import type { Knex } from 'knex';

import { GLOBAL_TABLES, TENANCY_SQL } from '../../tenancy/tenancy-sql';

/**
 * Yelly: re-create the tenancy functions.
 *
 * yelly_create_tenant() used a DELETE without WHERE, which Supabase's
 * pg-safeupdate refuses for API requests ("DELETE requires a WHERE clause").
 * TENANCY_SQL is idempotent, so it is simply run again.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(TENANCY_SQL);
  await knex.raw('SELECT public.yelly_apply_tenancy(?::text[])', [GLOBAL_TABLES]);
}

export async function down(): Promise<void> {
  // Nothing to undo: the previous function bodies were faulty.
}
