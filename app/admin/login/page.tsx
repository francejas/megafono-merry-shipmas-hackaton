import { headers } from 'next/headers';
import { Suspense } from 'react';
import { redirectIfSignedIn } from '@/src/auth/guards';
import { LoginForm } from './login-form';

async function LoginGate() {
  await redirectIfSignedIn(await headers());
  return <LoginForm />;
}

export default function LoginPage() {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center px-6 pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)]">
      <div className="mb-10">
        <span className="beacon" aria-hidden="true" />
        <h1 className="mt-5 text-4xl font-bold leading-none tracking-tight">Alertas MDP</h1>
        <p className="mt-2 text-sm font-medium uppercase tracking-[0.2em] text-[var(--roca)]">Demo · Panel de admins</p>
      </div>
      <Suspense fallback={<p className="text-[var(--roca)]">Cargando…</p>}>
        <LoginGate />
      </Suspense>
    </main>
  );
}
