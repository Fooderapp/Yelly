# Yelly sites Worker

Serves every published Yelly site from one Cloudflare R2 bucket, by hostname.
The builder's **Publish** exports the site into `sites/<tenantId>/` and points
`<slug>.<YELLY_SITES_DOMAIN>` at it (`hosts/<hostname>`).

## One-time setup

1. **Domain:** add the sites domain (for example `yellysites.hu`) to Cloudflare.
2. **DNS:** add a record `*` → `AAAA` `100::`, **Proxied** (orange cloud).
   It only needs to exist; the Worker answers every request.
3. **R2:** create a bucket named `yelly-sites`.
4. **R2 API token:** R2 → *Manage API tokens* → *Create API token*,
   permission *Object Read & Write*, limited to the `yelly-sites` bucket.
   Note the *Access Key ID*, the *Secret Access Key* and your *Account ID*.
5. **Worker:** in this folder, set your domain in `wrangler.toml`
   (`zone_name`; the route is `*/*`, so customers' domains reach it too), then:

   ```bash
   npx wrangler login
   npx wrangler deploy
   ```

6. **Vercel environment variables** (Production + Preview), then redeploy:

   | Variable | Value |
   | --- | --- |
   | `YELLY_R2_ACCOUNT_ID` | Cloudflare Account ID |
   | `YELLY_R2_ACCESS_KEY_ID` | R2 token Access Key ID |
   | `YELLY_R2_SECRET_ACCESS_KEY` | R2 token Secret Access Key |
   | `YELLY_R2_BUCKET` | `yelly-sites` (optional, this is the default) |
   | `YELLY_SITES_DOMAIN` | `yellysites.hu` |

After that, **Publish** in the builder also puts the site live at
`https://<workspace-slug>.yellysites.hu`, and the builder's site links point
there.

## Customers' own domains (Cloudflare for SaaS)

Settings → **Domains** in the builder connects a customer's domain. Adding
`example.hu` connects `www.example.hu` as the address and `example.hu` as a
redirect to it (root domains need a CNAME-capable DNS, which most providers
don't offer, so `www` is the address that always works). The customer adds a
CNAME to `cname.yellysites.hu`; Cloudflare validates the domain over HTTP,
issues the certificate, and only then does the builder point the hostname
at the site. 100 domains are included free; more cost $0.10 a month each.

1. **Enable:** Cloudflare dashboard → the `yellysites.hu` zone → SSL/TLS →
   **Custom Hostnames** → enable Cloudflare for SaaS (needs a payment method,
   even within the free 100).
2. **Fallback origin:** add DNS record `fallback` → `AAAA` `100::`, Proxied,
   and set `fallback.yellysites.hu` as the **Fallback Origin** on that page.
3. **CNAME target:** add DNS record `cname` → `CNAME` `fallback.yellysites.hu`,
   Proxied. This is what customers point their domains at.
4. **API token:** My Profile → API Tokens → Create token → custom, permission
   *Zone · SSL and Certificates · Edit*, zone `yellysites.hu`.
5. **Vercel environment variables**, then redeploy:

   | Variable | Value |
   | --- | --- |
   | `YELLY_CF_API_TOKEN` | the token from step 4 |
   | `YELLY_CF_ZONE_ID` | Zone ID (zone Overview page, right column) |
   | `YELLY_CNAME_TARGET` | `cname.yellysites.hu` (optional, this is the default) |

6. Redeploy the Worker if `wrangler.toml` still has the old
   `*.yellysites.hu/*` route: the route must be `*/*`.

## Suspended sites and the uptime check

1. **Worker code:** paste the current `dashboard-worker.js` and Deploy.
   Suspended sites then show "unavailable" (503); an older Worker says "not
   published yet" (404).
2. **Secret:** create one with `openssl rand -hex 32`. If Vercel already has a
   `CRON_SECRET`, use that value instead.
   - Vercel: add `CRON_SECRET`, then redeploy.
   - Worker → Settings → Variables and Secrets: `CRON_SECRET` (type Secret,
     same value) and `APP_URL` (type Text): the builder's final address, e.g.
     `https://www.yelly.hu`. An address that redirects does not work.
3. **Schedule:** Worker → Settings → Trigger Events → Add → Cron Triggers:
   `*/5 * * * *`.
4. **Email:** alerts need the `YELLY_SMTP_*` variables (`tenancy/README.md`).

The platform console shows when the check last ran.

## Tests

```bash
node --test cloudflare/sites-worker/worker.test.mjs
```

## Uploaded files in R2

With `YELLY_ASSETS_STORAGE=r2`, files uploaded in the builder go to the same
bucket (`assets/<tenantId>/<path>`) and the Worker serves them at
`https://files.yellysites.hu/<tenantId>/<path>` (the `*` record already covers
`files.`). Egress from R2 is free.

1. **CORS** (large uploads go from the browser straight to R2): R2 → the
   bucket → Settings → CORS Policy → Add, paste:

   ```json
   [{ "AllowedOrigins": ["https://yelly.hu"], "AllowedMethods": ["PUT"], "AllowedHeaders": ["content-type"], "MaxAgeSeconds": 3600 }]
   ```

2. **Worker:** paste the current `dashboard-worker.js` again (it serves the
   files host) and Deploy.
3. **Vercel:** add `YELLY_ASSETS_STORAGE` = `r2`, Redeploy.
4. **Right away:** platform console → Files → move earlier files to R2.
   Until that has run, files uploaded before the switch don't show in the
   builder's image proxy.
