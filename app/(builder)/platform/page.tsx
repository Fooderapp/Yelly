import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { getAuthUser } from '@/lib/supabase-auth';
import { tenantIdOfUser } from '@/tenancy/tenant-id';
import { isPlatformAdminEmail } from '@/tenancy/platform-admins';
import PlatformConsole from '@/tenancy/ui/PlatformConsole';
import SignInFirst from '@/tenancy/ui/SignInFirst';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Platform',
  robots: { index: false, follow: false },
};

/** Yelly's operator console: workspaces (tenants) and their owners. */
export default async function PlatformPage() {
  const auth = await getAuthUser();
  if (!auth) return <SignInFirst />;
  // Anyone else gets the same 404 as a page that does not exist.
  if (!isPlatformAdminEmail(auth.user.email)) notFound();

  return (
    <PlatformConsole
      adminEmail={auth.user.email ?? ''}
      hasWorkspace={!!tenantIdOfUser(auth.user)}
    />
  );
}
