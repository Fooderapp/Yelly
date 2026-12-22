/** Checks on a form message from a published site, before upstream's own spam screening. */

/** Upstream caps the fields at 64 KB; this caps the whole request, whatever the site's spam settings. */
export const MAX_BODY_BYTES = 80 * 1024;
/** Messages one site accepts in 24 hours, so a flood cannot fill the database. */
export const DAILY_MESSAGE_LIMIT = 1000;
/** Messages per site in 24 hours that are emailed through Yelly's own sender. */
export const DAILY_EMAIL_LIMIT = 100;

export interface SiteFormBody {
  formId: string;
  pageId?: string;
  layerId?: string;
  pageUrl?: string;
  payload: Record<string, unknown>;
}

const text = (value: unknown, max: number): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined;

const isFieldValue = (value: unknown): boolean =>
  typeof value === 'string' || (Array.isArray(value) && value.every((v) => typeof v === 'string'));

/** The parsed body, or null when it isn't what our form script sends. */
export function parseSiteFormBody(raw: string): SiteFormBody | null {
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!body || typeof body !== 'object') return null;
  const formId = text(body.form_id, 200);
  const payload = body.payload;
  if (!formId || !payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  if (!Object.values(payload).every(isFieldValue)) return null;
  return {
    formId,
    pageId: text(body.page_id, 100),
    layerId: text(body.layer_id, 400),
    pageUrl: text(body.page_url, 2000),
    payload: payload as Record<string, unknown>,
  };
}

/**
 * Headers for upstream's screening. It compares Origin with the request's
 * host; here the origin has already been matched to the site, so the site's
 * host is the one to compare with.
 */
export function screeningHeaders(headers: Headers, siteHost: string): Headers {
  const out = new Headers(headers);
  out.set('host', siteHost);
  out.set('x-forwarded-host', siteHost);
  return out;
}
