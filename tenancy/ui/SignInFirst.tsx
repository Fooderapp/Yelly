import Link from 'next/link';

import { Button } from '@/components/ui/button';

export default function SignInFirst() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-neutral-950 p-6">
      <div className="max-w-sm text-center flex flex-col gap-4 items-center">
        <h1 className="text-base font-medium text-white">Platform</h1>
        <p className="text-sm text-white/60">Jelentkezz be az üzemeltetői fiókoddal.</p>
        <Button asChild size="default">
          <Link href="/ycode">Bejelentkezés</Link>
        </Button>
      </div>
    </div>
  );
}
