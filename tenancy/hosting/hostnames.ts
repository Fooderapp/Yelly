/** Hostname helpers for custom domains, shared by the server and the settings page. */

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
// Second-level registries where the registrable name has three labels.
const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'gov', 'ac', 'edu', 'or', 'ne', 'go']);

/** "https://WWW.Example.hu/about" → "www.example.hu", or null if it isn't a hostname. */
export function normalizeHostname(input: string): string | null {
  let value = input.trim().toLowerCase();
  value = value.replace(/^[a-z]+:\/\//, '').split(/[/?#]/)[0].replace(/:\d+$/, '').replace(/\.$/, '');
  if (!value || value.length > 253) return null;
  try {
    value = new URL(`http://${value}`).hostname; // punycode for accented domains
  } catch {
    return null;
  }
  const labels = value.split('.');
  if (labels.length < 2 || !labels.every((l) => LABEL.test(l)) || !/^[a-z]{2,63}$|^xn--/.test(labels.at(-1)!)) return null;
  return value;
}

/** Whether a hostname is a registrable root (example.hu, example.co.uk). */
export function isRootDomain(hostname: string): boolean {
  const labels = hostname.split('.');
  if (labels.length === 2) return true;
  return labels.length === 3 && labels[2].length === 2 && SECOND_LEVEL.has(labels[1]);
}

/** What adding a domain connects: the address and, for a root, its redirect. */
export function plan(hostname: string): Array<{ hostname: string; redirectTo: string | null; primaryCandidate: boolean }> {
  if (isRootDomain(hostname)) {
    const www = `www.${hostname}`;
    return [
      { hostname: www, redirectTo: null, primaryCandidate: true },
      { hostname, redirectTo: www, primaryCandidate: false },
    ];
  }
  if (hostname.startsWith('www.') && isRootDomain(hostname.slice(4))) {
    return plan(hostname.slice(4));
  }
  return [{ hostname, redirectTo: null, primaryCandidate: true }];
}

/** The DNS record name to create at the domain's provider ("www", "shop", or "@" for the root). */
export function dnsName(hostname: string): string {
  if (isRootDomain(hostname)) return '@';
  const labels = hostname.split('.');
  const rootLabels = isRootDomain(labels.slice(-3).join('.')) && labels.length > 3 ? 3 : 2;
  return labels.slice(0, labels.length - rootLabels).join('.') || '@';
}
