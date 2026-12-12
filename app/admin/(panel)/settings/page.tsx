import Link from 'next/link';
import { Suspense } from 'react';
import { getAdminContext } from '@/src/auth/guards';
import { loadChannelState } from '@/src/publish/channel/state';
import { ChannelPanel } from './channel-panel';

async function SettingsContent() {
  await getAdminContext();
  const initial = await loadChannelState();
  return (
    <main className="flex flex-1 flex-col gap-4 px-4 py-4 pb-[calc(env(safe-area-inset-bottom)+1.5rem)]">
      <Link href="/admin" className="flex h-11 items-center text-sm font-semibold underline underline-offset-2">
        ← Volver a la cola
      </Link>
      <h1 className="text-xl font-bold">Ajustes</h1>
      <ChannelPanel initial={initial} />
    </main>
  );
}

export default function SettingsPage() {
  return (
    <Suspense fallback={<p className="p-6 text-[var(--roca)]">Cargando…</p>}>
      <SettingsContent />
    </Suspense>
  );
}
