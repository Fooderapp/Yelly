/**
 * Who may use the platform console and API: a signed-in user listed in
 * YELLY_PLATFORM_ADMINS, or a caller with the YELLY_PLATFORM_SECRET token.
 */

import { getAuthUser } from '@/lib/supabase-auth';

import { isPlatformAuthorized } from './platform';
import { isPlatformAdminEmail } from './platform-admins';

export async function getPlatformAdmin(): Promise<{ email: string } | null> {
  const auth = await getAuthUser();
  const email = auth?.user.email;
  return email && isPlatformAdminEmail(email) ? { email } : null;
}

export async function authorizePlatformRequest(authorization: string | null): Promise<boolean> {
  if (isPlatformAuthorized(authorization)) return true;
  return (await getPlatformAdmin()) !== null;
}
