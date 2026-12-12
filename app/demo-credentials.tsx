import { env } from '@/src/config/env';

/** Cuenta de prueba del jurado (DEMO_ADMIN_EMAIL y DEMO_ADMIN_PASSWORD), o null si no está configurada. */
export function demoAdmin(): { email: string; password: string } | null {
  const { DEMO_ADMIN_EMAIL: email, DEMO_ADMIN_PASSWORD: password } = env;
  return email && password ? { email, password } : null;
}

/** Tarjeta con la cuenta de prueba. `tone` elige colores para fondo oscuro (home) o claro (login). */
export function DemoCredentials({ tone = 'light' }: { tone?: 'light' | 'dark' }) {
  const demo = demoAdmin();
  if (!demo) return null;
  return (
    <section className={`demo-cred demo-cred-${tone}`} aria-labelledby="demo-cred-title">
      <h2 id="demo-cred-title">Cuenta de prueba para el jurado</h2>
      <dl>
        <dt>Email</dt>
        <dd translate="no">{demo.email}</dd>
        <dt>Contraseña</dt>
        <dd translate="no">{demo.password}</dd>
      </dl>
    </section>
  );
}
