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
   (`*.yellysites.hu/*` and `zone_name`), then:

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

## Tests

```bash
node --test cloudflare/sites-worker/worker.test.mjs
```
