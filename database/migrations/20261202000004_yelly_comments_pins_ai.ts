import type { Knex } from 'knex';

/**
 * Yelly comments: where on the element the pin sits, and the state of an AI
 * run working on the thread.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE public.yelly_comments
      ADD COLUMN IF NOT EXISTS anchor jsonb NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS ai_status text CHECK (ai_status IN ('queued', 'working', 'done', 'failed')),
      ADD COLUMN IF NOT EXISTS ai_error text;
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE public.yelly_comments
      DROP COLUMN IF EXISTS anchor, DROP COLUMN IF EXISTS ai_status, DROP COLUMN IF EXISTS ai_error;
  `);
}
