#!/usr/bin/env bash
# Builds a throwaway database that imitates Supabase (roles, auth, storage),
# runs every Ycode migration plus Yelly's tenancy migration, then runs the
# isolation checks in isolation.sql.
#
# Needs a local Postgres you can reach as superuser `postgres`:
#   PGHOST=/tmp/pg PGPORT=5433 tenancy/test/run-db-test.sh
set -euo pipefail
cd "$(dirname "$0")/../.."

export PGUSER=postgres
psql -qX -d postgres -c "DROP DATABASE IF EXISTS ycode" >/dev/null
for role in tenant_scoped authenticator anon authenticated service_role; do
  psql -qX -d postgres -c "DROP ROLE IF EXISTS $role" >/dev/null 2>&1 || true
done
psql -qX -d postgres -f tenancy/test/supabase-sim.sql >/dev/null

KNEXFILE=.yelly-test-knexfile.cjs
trap 'rm -f "$KNEXFILE"' EXIT
cat > "$KNEXFILE" <<JS
module.exports = { client: 'pg',
  connection: { host: process.env.PGHOST || 'localhost', port: Number(process.env.PGPORT || 5432), user: 'postgres', database: 'ycode' },
  migrations: { directory: '$PWD/database/migrations', extension: 'ts', loadExtensions: ['.ts'], tableName: 'migrations' } };
JS
NODE_NO_WARNINGS=1 TS_NODE_TRANSPILE_ONLY=1 TS_NODE_PROJECT=tsconfig.test.json \
  NODE_OPTIONS="--no-experimental-strip-types --require ts-node/register --require tsconfig-paths/register" \
  npx knex migrate:latest --knexfile "$KNEXFILE" --cwd "$PWD"

psql -X -d ycode -f tenancy/test/isolation.sql
