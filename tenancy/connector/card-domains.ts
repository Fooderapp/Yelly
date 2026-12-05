/**
 * What the site card may frame. Claude refuses the whole view if it refuses one
 * origin, and asks the person again whenever the list changes, so the list is
 * short and the same for every site.
 */

/** Origins the card frames: the builder (draft preview) and the sites domain (live). Kept short and stable. */
export function cardFrameDomains(baseUrl: string, sitesDomain: string | null): string[] {
  const out = new Set<string>();
  if (sitesDomain) {
    out.add(`https://${sitesDomain}`);
    out.add(`https://*.${sitesDomain}`);
  }
  try {
    const base = new URL(baseUrl);
    const covered = sitesDomain && (base.hostname === sitesDomain || base.hostname.endsWith(`.${sitesDomain}`));
    // Claude refuses the whole view over one refused origin, so never send localhost or plain http.
    if (base.protocol === 'https:' && !covered && !/^(localhost|[\d.]+)$/.test(base.hostname)) out.add(base.origin);
  } catch {
    // ignore
  }
  return [...out];
}
