/**
 * The workspace's published site address (custom domain, or the free
 * <slug>.<sitesDomain> address), for the builder's "open site" links and the
 * Publish popover. Null when Yelly hosting is not set up.
 */
export async function fetchYellySiteUrl(): Promise<string | null> {
  try {
    const response = await fetch('/ycode/api/hosting');
    if (!response.ok) return null;
    const result = await response.json();
    const url: unknown = result?.data?.site?.url;
    return typeof url === 'string' && url ? url.replace(/\/+$/, '') : null;
  } catch {
    return null;
  }
}
