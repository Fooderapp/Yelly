'use client';

import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { createBrowserClient } from '@/lib/supabase-browser';

/** Shown to a signed-in user who does not belong to any workspace. */
export default function NoWorkspace() {
  const [signingOut, setSigningOut] = useState(false);

  const signOut = async () => {
    setSigningOut(true);
    const client = await createBrowserClient();
    await client?.auth.signOut();
    window.location.href = '/ycode';
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-neutral-950 p-6">
      <div className="max-w-sm text-center flex flex-col gap-4 items-center">
        <h1 className="text-base font-medium text-white">Your account has no workspace yet</h1>
        <p className="text-sm text-white/60">
          Ask the person who invited you to send a new invitation, then open the link in that email.
        </p>
        <Button
          variant="secondary" size="default"
          onClick={signOut} disabled={signingOut}
        >
          Sign out
        </Button>
      </div>
    </div>
  );
}
