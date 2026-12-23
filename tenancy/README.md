# Yelly multi-tenancy

Yelly is Ycode with many customers (tenants) in one installation. Each
customer signs in to the same editor and only ever sees their own website.

All Yelly code lives in this folder, plus a few lines in `proxy.ts`,
`tsconfig.json` and `package.json`, and one migration
(`database/migrations/20261201000001_yelly_tenancy.ts`). Upstream Ycode
files are otherwise untouched, so new Ycode releases can be merged.

## How isolation works

| Layer | What enforces it | File |
| --- | --- | --- |
| Database rows | `tenant_id` on every content table, a RESTRICTIVE RLS policy, and a PostgREST pre-request hook that demotes tenant requests from `service_role` to `tenant_scoped` | `tenancy-sql.ts` |
| Which tenant a request is for | `proxy.ts` strips any incoming `x-tenant-id`, then sets it from the signed-in user's `app_metadata.tenant_id` | `proxy-tenancy.ts` |
| Server code | `@/lib/supabase-server` is mapped to an overlay whose `getSupabaseAdmin()` returns a client that sends the tenant header; with no tenant it returns null | `supabase-server.ts` |
| Storage files | Every object path gets the tenant id as its first folder | `scope-client.ts` |
| Users and invites | Auth admin calls only see and change users of the tenant | `scope-client.ts` |
| Live collaboration | Realtime channel names get the tenant id in front, in the browser and on the server | `supabase-browser.ts`, `scope-client.ts`, `mcp-broadcast.ts` |
| MCP (AI clients) | The token, OAuth code or refresh token is looked up to find its tenant; the route then validates it again inside that tenant | `proxy-mcp.ts` |

A signed-in user's browser token carries the tenant in `app_metadata`, and the
database takes the tenant from there for `authenticated` requests, so a user
can never pick another tenant with a header.

Closed for now (they work on the whole database, or have no signed-in user):
`.ycode` project import/export, devtools, template apply, the public v1 API,
and serving published sites from this app.

The "Build with AI" launcher (`ui/AgentLauncher.tsx`, one line in
`app/(builder)/ycode/layout.tsx`) opens once for every new user and stays in
the corner of the editor: the connector URL for Claude.ai / ChatGPT, a
private URL for Cursor / Claude Code, and starter prompts. Published sites go to the
customer's own hosting through the static export.

## Agencies and multiple sites

A **site** is a tenant: its own isolated workspace, exactly as above. An
**agency** (`agencies` table, `tenants.agency_id`) groups sites under one
account and, later, one subscription.

Who can open which site lives in the user's `app_metadata`
(`tenancy/memberships.ts`):

- `tenant_id` + `role`: the active site and the role there. Everything
  (RLS, the tenant header, realtime channels) keys on these, unchanged.
- `sites: { [tenantId]: role }`: every site the person is a member of.
- `agency_id` + `agency_role` (`owner` | `admin` | `member`): agency staff
  open every site of their agency (owner → owner, admin → admin,
  member → designer) without being listed in `sites`.

Switching (`POST /ycode/api/sites/switch`, the site switcher in the header)
checks access, makes the site active, then the browser refreshes its session
and reloads. Agency owners and admins create client sites from the switcher
up to the agency's `site_limit` (`POST /ycode/api/sites`); the creator
becomes the site's owner. Everyone else creates sites of their own there, up
to their account's limit: `site_limit` in `app_metadata`, 3 when not set
(`accountPlan()` in `memberships.ts`). Only sites they own outside an agency
count. An account that nobody invited, or that owns a suspended site, cannot
create any. A user without an active site lands on
`/no-workspace`, which lists their sites or offers to create the first one.

Member management in a site's Users settings only ever touches that site's
membership: an invite to an existing account adds the site to it, a role
change leaves the person's other sites alone, and removing someone who has
other sites (or an agency) removes the membership, not the account. Agency
staff who are not explicit members are not listed, so a client cannot
remove them.

The platform console creates agencies (name, owner email, site limit),
changes limits, suspends agencies and moves sites into an agency. Its
"Felhasználók" section sets the site limit of a single account
(`/ycode/api/platform/accounts`).

## AI connector across sites and in-chat views

**Account connector** (`tenancy/connector/account-tokens.ts`): Build with AI →
"All my sites" creates `https://<builder>/ycode/mcp/yelly_<secret>`, tied to a
person, not a site (table `yelly_account_tokens`, global, hashed). It works as
a URL-only connector in Claude, ChatGPT, Cursor and Claude Code. On every MCP
request proxy.ts resolves it to the connector's selected site, re-checking
access each time (no cache, so a switch applies to the very next request on
any instance), and sets the tenant header; upstream tools run unchanged on
that site. `validateToken` is overlaid (`tenancy/mcp-token-repository.ts`) to
accept these tokens only for the site the proxy picked.

**Tools** (`tenancy/connector/mcp-tools.ts`, via upstream's `extraTools`):
`list_sites`, `select_site`, `show_site`; upstream's `publish` is wrapped so
publishing from an AI also exports to Yelly hosting and reports the live URL.

**Domains** (`tenancy/connector/domain-tools.ts`): `list_domains`,
`add_domain`, `set_primary_domain`, `remove_domain`, on the same code as
Settings → Domains. Changes need an account connector whose person is an owner
or admin of the site, checked on every call; one-site connections can only
list. `remove_domain` takes two calls: the first only returns what would be
disconnected and a signed code (site + domains + 10 min), the second needs it.

**MCP Apps views** (`tenancy/connector/app-views.ts`): `list_sites` shows a
site picker, `show_site` a site card (live preview in a frame, pages,
unpublished changes, Publish, Open in editor → `/ycode?site=<id>`, which the
site switcher opens). Plain HTML with a small inlined JSON-RPC bridge
(protocol 2026-01-26); hosts without MCP Apps show the tools' text.

**Draft preview and comments in the card**: the card frames Ycode's own
draft preview through a signed link, `/yp/<token>/<path>`
(`connector/preview-link.ts`: site + 1 h expiry, HMAC with
YELLY_PREVIEW_SECRET or a key derived from the Supabase service key). The
proxy verifies it and rewrites to `/ycode/preview/...` for that site
without a session (GET only). `PreviewBridge` (mounted in upstream's preview
layout, active only under `/yp/` in a frame) keeps navigation inside the
signed preview and, in comment mode, reports the clicked element
(`data-layer-id`, anchor) to the card and draws the open comments as pins.
The card saves comments with `add_comment` (visible to the app only), so they
appear in the editor as well, and hands them to the AI with a chat message.

## Comments

Figma-style comments on the canvas (`ui/comments/`): press **C** (or the
Comment button), click any element, write what should change. Pins stay on
their element through scrolling, zoom and layout changes.

The AI works on them three ways:
- **Ask AI to fix / AI: fix all**: the server runs Ycode's built-in agent on
  each thread (`comments/ai-runner.ts`, the workspace's own provider key from
  Settings → AI), posts its answer as a reply and resolves threads it changed.
- **AI works on new comments** (toggle): every new comment, or a reply that
  re-opens a thread, starts that run automatically.
- **MCP** (Claude, ChatGPT, Cursor): `list_comments`, `reply_to_comment`,
  `resolve_comment` (`comments/mcp-tools.ts`, added through upstream's
  `extraTools`), or "Copy for AI" for any chat.

Table: `yelly_comments`, per tenant. Changes are broadcast live.

## Hosting

Publish exports the workspace's site to Cloudflare R2 (`hosting/`), served by
the Worker in `cloudflare/sites-worker` at `https://<slug>.<YELLY_SITES_DOMAIN>`.
The hook is upstream's `dispatchSitePublishedEvent()` (overlay:
`webhook-service.ts`), so the Publish button itself is unchanged; the export
engine accepts our writer through one small option (`exportSite(jobId,
{ writers })`). `GET/POST /ycode/api/hosting` shows the site address and
publishes again. Setup: `cloudflare/sites-worker/README.md`.


### Forms on published sites

Published pages are static, so publishing adds a small script to every page
with a form (`forms/runtime.ts`). It posts to `/ycode/api/site-forms` on the
builder. That route is public: it takes the site from the browser's Origin
header (free address or connected domain, active sites only), never from the
body, and then runs in that site's tenant. Sites published before this change
need one more Publish.

- **Spam:** upstream's honeypot, per-IP limit and size caps (Settings →
  Security), plus 1,000 messages per site in 24 hours.
- **Email** (`forms/notify.ts`): to the address set on the form, otherwise to
  the site's owners. Sent through the site's own SMTP settings when it has
  them, otherwise through Yelly's sender, at most 100 a day per site. Messages
  are always saved under Forms, emailed or not.

| Variable | Value |
| --- | --- |
| `YELLY_SMTP_HOST` | e.g. `smtp.resend.com` |
| `YELLY_SMTP_PORT` | optional, default `465` |
| `YELLY_SMTP_USER` | e.g. `resend` |
| `YELLY_SMTP_PASSWORD` | the provider's API key |
| `YELLY_MAIL_FROM` | e.g. `Yelly <ertesites@yelly.hu>`; the domain must be verified at the provider |
| `YELLY_APP_URL` | optional: the builder's address; by default the one Publish was pressed on |

### Custom domains

Settings → **Domains** (`tenancy/ui/DomainsSettings.tsx`, added to upstream's
settings menu through the `lib/settings-nav-items` overlay) connects a
customer's domain as a Cloudflare for SaaS custom hostname
(`tenancy/hosting/cloudflare.ts`, `domains.ts`; table `yelly_domains`, per
tenant, hostname unique across tenants). Adding `example.hu` connects
`www.example.hu` plus `example.hu` redirecting to it. The hostname is mapped
to the site in R2 only once Cloudflare reports both the hostname and its
certificate active, i.e. once its DNS points at us. The main domain becomes
the site's address (`tenants.settings.site_url`). Setup steps:
`cloudflare/sites-worker/README.md`.

### Versions, suspension and deletion

- **Versions** (`hosting/versions.ts`): every publish is also kept in R2
  (`versions/<tenantId>/`, equal files stored once, the last 10). Settings →
  **Hosting** or the AI (`list_versions`, `restore_version`) puts one live
  again. Only the live site changes, not the editor's content.
- **Suspend** (platform console): nobody can open the site, and its addresses
  answer "unavailable" within about a minute.
- **Delete** (Settings → Hosting, owner only, by typing the name): the same,
  plus hidden from its members and not counted toward their limit. Nothing is
  erased; the console's **Visszaállítás** brings it back. Its address and
  domains stay reserved. There is no permanent erase yet.

### Uptime check

`GET /api/cron/uptime` (`uptime/monitor.ts`) opens every active site's main
address and emails `YELLY_PLATFORM_ADMINS` through `YELLY_SMTP_*` after two
failed runs in a row, and again when the site is back. The sites Worker's cron
trigger calls it every five minutes; both sides need the same `CRON_SECRET`.
Setup: `cloudflare/sites-worker/README.md`. It runs on the builder, so it
cannot report an outage of the builder itself.

## First deployment

1. Create the Supabase project and connect it through Ycode's setup wizard as
   usual. The wizard runs all migrations, including the tenancy one.
2. In Vercel, add the environment variables:
   - `YELLY_PLATFORM_ADMINS`: your email address (comma-separated for more).
     These accounts can open the platform console at `/platform`.
   - `YELLY_PLATFORM_SECRET` (optional): a random string of at least 32
     characters (`openssl rand -hex 32`) for scripts and curl.
3. Sign in, open `/platform` (a signed-in admin without a workspace is sent
   there automatically) and create your own workspace with your own email,
   then your customers' workspaces. The same works with curl:

   ```bash
   curl -X POST https://<your-app>/ycode/api/platform/tenants \
     -H "Authorization: Bearer $YELLY_PLATFORM_SECRET" \
     -H "Content-Type: application/json" \
     -d '{"slug":"demo","name":"Demo Kft.","ownerEmail":"owner@example.com"}'
   ```

   The owner gets Supabase's invitation email. If the email already has an
   account without a workspace (such as the admin created in the setup
   wizard), it is linked to the new tenant instead.

Other platform calls (same header):

- `GET /ycode/api/platform/tenants`: list tenants
- `PATCH /ycode/api/platform/tenants` `{"id":"…","status":"suspended"}`: `suspended`, `deleted` or `active`
- `POST /ycode/api/platform/tenancy`: re-apply isolation (see below)

## Merging a new Ycode release

```bash
git fetch upstream
git merge upstream/main
npm run test:tenancy
```

After deploying: run `POST /ycode/api/setup/migrate`, then
`POST /ycode/api/platform/tenancy`, so tables added by the release get a
`tenant_id` and the isolation policy.

Watch for upstream migrations that **insert** rows: they have no tenant and
will fail on the `NOT NULL` tenant column. Such seed rows belong to the
starter template tenant (`00000000-0000-0000-0000-000000000000`).

## Tests

- `npm run test:tenancy`: unit tests for the overlay, proxy hooks and scoping.
- `npm run test:tenancy-db`: builds a local database that imitates Supabase,
  runs every migration and checks isolation end to end. Needs a local
  Postgres reachable as `postgres` (set `PGHOST` / `PGPORT`).

Still to verify on a real Supabase project: that it accepts the pre-request
hook (`ALTER ROLE authenticator SET pgrst.db_pre_request`) and the
`GRANT tenant_scoped TO service_role` used to switch roles.
