import type { Metadata } from 'next';

import NoWorkspace from '@/tenancy/ui/NoWorkspace';

export const metadata: Metadata = {
  title: 'No workspace',
  robots: { index: false, follow: false },
};

export default function NoWorkspacePage() {
  return <NoWorkspace />;
}
