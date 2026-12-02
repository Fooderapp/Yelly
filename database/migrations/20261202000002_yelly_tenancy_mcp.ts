import type { Knex } from 'knex';

import { GLOBAL_TABLES, TENANCY_SQL } from '../../tenancy/tenancy-sql';

/**
 * Yelly: let tenant-scoped requests read and register MCP OAuth clients
 * (shared by all tenants), so MCP can be opened per tenant.
 * TENANCY_SQL is idempotent, so it is simply run again.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(TENANCY_SQL);
  await knex.raw('SELECT public.yelly_apply_tenancy(?::text[])', [GLOBAL_TABLES]);
}

export async function down(): Promise<void> {
  // Grants only; nothing to undo.
}
