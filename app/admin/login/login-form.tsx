'use client';

import { createAuthClient } from 'better-auth/react';
import { useRouter } from 'next/navigation';
import type { FormEvent } from 'react';
import { useAction } from '../use-action';

const authClient = createAuthClient();

export function LoginForm() {
  const router = useRouter();
  const { busy, error, run } = useAction();

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    void run(
      'login',
      async () => {
        const { error: err } = await authClient.signIn.email({
          email: String(data.get('email') ?? '').trim(),
          password: String(data.get('password') ?? ''),
        });
        if (err) return err.status === 429 ? 'Demasiados intentos. Probá de nuevo en un minuto.' : 'Email o contraseña incorrectos';
        router.replace('/admin');
        router.refresh();
      },
      'No pudimos conectar. Revisá tu conexión y probá de nuevo.',
    );
  }

  const field =
    'mt-1.5 block h-12 w-full rounded-lg border border-[var(--sal)] bg-white px-3.5 text-base text-[var(--mar)]';

  return (
    <form onSubmit={onSubmit} className="space-y-5" noValidate>
      <div>
        <label htmlFor="email" className="text-sm font-semibold">
          Email
        </label>
        <input id="email" name="email" type="email" autoComplete="username" inputMode="email" required className={field} />
      </div>
      <div>
        <label htmlFor="password" className="text-sm font-semibold">
          Contraseña
        </label>
        <input id="password" name="password" type="password" autoComplete="current-password" required className={field} />
      </div>
      <p role="alert" aria-live="polite" className="min-h-5 text-sm font-medium text-[var(--alerta)]">
        {error}
      </p>
      <button
        type="submit"
        disabled={busy !== null}
        className="h-12 w-full rounded-lg bg-[var(--mar)] text-base font-semibold text-[var(--espuma)] transition-colors hover:bg-[var(--mar-2)] disabled:opacity-60"
      >
        {busy ? 'Entrando…' : 'Entrar'}
      </button>
    </form>
  );
}
