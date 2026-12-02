/** Kept apart from worker.js: a Worker module may only export its handler. */

/** Object keys to try for a URL path, best match first. */
export function candidates(pathname) {
  let path;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    return [];
  }
  path = path.replace(/^\/+/, '');
  if (path.split('/').some((s) => s === '..' || s.startsWith('_manifest'))) return [];
  if (path === '') return ['index.html'];
  if (path.endsWith('/')) return [`${path}index.html`];
  return [path, `${path}/index.html`, `${path}.html`];
}
