import Link from 'next/link';
import { Suspense } from 'react';
import { getAdminContext } from '@/src/auth/guards';
import { PushMenu } from './push-menu';
import { SignOutButton } from './sign-out-button';

// Primera barrera de UX: sin sesión redirige al login. NO protege las páginas (se renderizan por
// separado del layout): cada página que lea datos debe llamar a getAdminContext() ella misma.
// Los route handlers usan withAdmin.
async function PanelGate({ children }: { children: React.ReactNode }) {
  await getAdminContext();
  return children;
}

export default function PanelLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-2xl flex-col">
      <header className="relative z-20 flex items-center justify-between bg-[var(--mar)] px-4 pb-3 pt-[calc(env(safe-area-inset-top)+0.75rem)] text-[var(--espuma)]">
        <div className="flex items-center gap-3">
          <span className="beacon" aria-hidden="true" />
          <span className="text-lg font-bold tracking-tight">
            Alertas MDP <span className="font-medium text-[var(--sal)]">· Demo</span>
          </span>
        </div>
        <div className="flex items-center gap-2">
          <Link href="/admin/settings" className="flex h-11 items-center rounded-lg px-3 text-sm font-semibold">
            Ajustes
          </Link>
          <Suspense fallback={null}>
            <PushMenu />
          </Suspense>
          <SignOutButton />
        </div>
      </header>
      <Suspense fallback={<p className="p-6 text-[var(--roca)]">Cargando…</p>}>
        <PanelGate>{children}</PanelGate>
      </Suspense>
    </div>
  );
}
