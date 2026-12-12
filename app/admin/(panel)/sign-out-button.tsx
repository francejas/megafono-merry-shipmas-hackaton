'use client';

import { createAuthClient } from 'better-auth/react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

const authClient = createAuthClient();

export function SignOutButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function signOut() {
    setBusy(true);
    await authClient.signOut();
    router.replace('/admin/login');
    router.refresh();
  }

  return (
    <button
      type="button"
      onClick={signOut}
      disabled={busy}
      className="h-10 rounded-lg border border-[var(--roca)] px-4 text-sm font-semibold disabled:opacity-60"
    >
      {busy ? 'Saliendo…' : 'Salir'}
    </button>
  );
}
