import type { Knex } from 'knex';

import { GLOBAL_TABLES } from '../../tenancy/tenancy-sql';

/**
 * Yelly: comments on elements, for people and AI agents (MCP) to work
 * through feedback together. Per tenant like every content table.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE IF NOT EXISTS public.yelly_comments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      parent_id uuid REFERENCES public.yelly_comments(id) ON DELETE CASCADE,
      page_id uuid,
      component_id uuid,
      layer_id text,
      layer_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
      body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 5000),
      author_kind text NOT NULL DEFAULT 'user' CHECK (author_kind IN ('user', 'ai')),
      author_id uuid,
      author_name text NOT NULL DEFAULT '',
      status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
      resolved_at timestamptz,
      resolved_by text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS yelly_comments_page_idx ON public.yelly_comments (page_id, status);
    CREATE INDEX IF NOT EXISTS yelly_comments_parent_idx ON public.yelly_comments (parent_id);
  `);
  await knex.raw('SELECT public.yelly_apply_tenancy(?::text[])', [GLOBAL_TABLES]);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw('DROP TABLE IF EXISTS public.yelly_comments');
}
