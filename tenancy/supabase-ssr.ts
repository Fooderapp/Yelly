/**
 * Overlay of the @supabase/ssr package (mapped in tsconfig "paths"), so every
 * Supabase client upstream creates (browser, server, proxy) stores the
 * builder's session under one protected cookie name.
 *
 * Why: customer sites are served from subdomains of the builder's domain
 * (<slug>.yelly.hu next to yelly.hu). A site's own JavaScript can't read the
 * builder's cookies, but it could set a cookie for the parent domain with the
 * session cookie's name and slip its own session into the builder. Browsers
 * refuse to let any page set a `__Host-` cookie with a Domain attribute, so
 * under that name the builder's session can only come from the builder.
 * `__Host-` requires Secure and Path=/, so it is used on HTTPS (production);
 * local development (http://localhost) keeps a plain name.
 */

import * as ssr from '@supabase/ssr/dist/main/index.js';

export * from '@supabase/ssr/dist/main/index.js';

const PRODUCTION = process.env.NODE_ENV === 'production';

export const AUTH_COOKIE_NAME = PRODUCTION ? '__Host-yelly-auth' : 'yelly-auth';

export function authCookieOptions() {
  return PRODUCTION
    ? { name: AUTH_COOKIE_NAME, secure: true, path: '/', sameSite: 'lax' as const }
    : { name: AUTH_COOKIE_NAME, path: '/', sameSite: 'lax' as const };
}

type Options = { cookieOptions?: Record<string, unknown> } & Record<string, unknown>;

function withAuthCookie<T>(options: T): T {
  const opts = (options ?? {}) as Options;
  // The name and security attributes are ours; other options pass through.
  return { ...opts, cookieOptions: { ...opts.cookieOptions, ...authCookieOptions() } } as T;
}

export const createServerClient = ((url: string, key: string, options: unknown) =>
  ssr.createServerClient(url, key, withAuthCookie(options) as never)) as typeof ssr.createServerClient;

export const createBrowserClient = ((url: string, key: string, options?: unknown) =>
  ssr.createBrowserClient(url, key, withAuthCookie(options) as never)) as typeof ssr.createBrowserClient;
