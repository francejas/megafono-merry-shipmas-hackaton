import { getAdminContext } from '@/src/auth/guards';
import { env } from '@/src/config/env';
import { PushToggle } from './push-toggle';

/** Menú del encabezado con el toggle de avisos. Request-time: la clave VAPID se lee en runtime. */
export async function PushMenu() {
  await getAdminContext();
  const vapidPublicKey = env.VAPID_PUBLIC_KEY ?? null;
  return (
    <details className="group relative">
      <summary className="flex h-10 cursor-pointer list-none items-center rounded-lg border border-[var(--roca)] px-3 text-sm font-semibold marker:hidden [&::-webkit-details-marker]:hidden">
        Avisos
      </summary>
      <div className="absolute right-0 top-12 z-30 w-[min(20rem,calc(100vw-2rem))] text-[var(--mar)] shadow-xl">
        <PushToggle vapidPublicKey={vapidPublicKey} />
      </div>
    </details>
  );
}
