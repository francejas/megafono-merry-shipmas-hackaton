'use client';

import { useEffect, useState } from 'react';
import { sendJson, useAction } from '../use-action';

type Status = 'checking' | 'unsupported' | 'ios-install' | 'blocked' | 'off' | 'on' | 'no-key';

function urlBase64ToUint8Array(base64: string) {
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob(padded.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent);
const isStandalone = () =>
  window.matchMedia('(display-mode: standalone)').matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true;

async function detect(vapidPublicKey: string | null): Promise<Status> {
  if (isIos() && !isStandalone()) return 'ios-install';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'unsupported';
  if (!vapidPublicKey) return 'no-key';
  if (Notification.permission === 'denied') return 'blocked';
  const reg = await navigator.serviceWorker.getRegistration('/admin');
  const sub = await reg?.pushManager.getSubscription();
  return sub && Notification.permission === 'granted' ? 'on' : 'off';
}

export function PushToggle({ vapidPublicKey }: { vapidPublicKey: string | null }) {
  const [status, setStatus] = useState<Status>('checking');
  const { busy, error, run } = useAction();

  useEffect(() => {
    let alive = true;
    detect(vapidPublicKey).then((s) => alive && setStatus(s));
    return () => {
      alive = false;
    };
  }, [vapidPublicKey]);

  const enable = () =>
    run(
      'enable',
      async () => {
        if (!vapidPublicKey) return;
        // El permiso se pide dentro del gesto del usuario (iOS lo exige).
        const permission = await Notification.requestPermission();
        if (permission !== 'granted') {
          setStatus(permission === 'denied' ? 'blocked' : 'off');
          return;
        }
        await navigator.serviceWorker.register('/sw.js', { scope: '/admin', updateViaCache: 'none' });
        const reg = await navigator.serviceWorker.ready;
        const sub =
          (await reg.pushManager.getSubscription()) ??
          (await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
          }));
        const res = await sendJson('/api/admin/push/subscribe', 'POST', sub);
        if (!res.ok) throw new Error(String(res.status));
        setStatus('on');
      },
      'No pudimos activar los avisos. Probá de nuevo.',
    );

  const disable = () =>
    run(
      'disable',
      async () => {
        const reg = await navigator.serviceWorker.getRegistration('/admin');
        const sub = await reg?.pushManager.getSubscription();
        if (sub) {
          await sendJson('/api/admin/push/subscribe', 'DELETE', { endpoint: sub.endpoint });
          await sub.unsubscribe();
        }
        setStatus('off');
      },
      'No pudimos desactivar los avisos. Probá de nuevo.',
    );

  const info: Partial<Record<Status, string>> = {
    checking: 'Revisando el estado de los avisos…',
    unsupported: 'Este navegador no admite avisos. Probá con Chrome, Edge o Safari actualizado.',
    'ios-install': 'En iPhone los avisos solo funcionan con la app instalada: tocá Compartir y elegí "Agregar a inicio". Después abrila desde el ícono.',
    blocked: 'Bloqueaste los avisos. Habilitalos desde los ajustes del navegador o de la app.',
    'no-key': 'Los avisos no están configurados en el servidor todavía.',
    on: 'Los avisos están activados en este dispositivo. Vas a recibir urgencias y pedidos de hablar con un admin.',
    off: 'Activá los avisos para enterarte de urgencias y coincidencias de patente.',
  };
  const disabled = busy !== null || status !== 'off';

  return (
    <section className="rounded-xl border border-[var(--sal)] bg-white p-4">
      <h2 className="text-base font-bold">Avisos en este dispositivo</h2>
      <p className="mt-1 text-sm text-[var(--roca)]" aria-live="polite">
        {info[status]}
      </p>
      {error && (
        <p role="alert" className="mt-2 text-sm font-medium text-[var(--alerta)]">
          {error}
        </p>
      )}
      {status === 'on' ? (
        <button
          type="button"
          onClick={disable}
          disabled={busy !== null}
          className="mt-3 h-11 rounded-lg border border-[var(--mar)] px-4 text-sm font-semibold disabled:opacity-60"
        >
          Desactivar avisos
        </button>
      ) : (
        <button
          type="button"
          onClick={enable}
          disabled={disabled}
          className="mt-3 h-11 rounded-lg bg-[var(--baliza)] px-4 text-sm font-bold text-[var(--mar)] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy ? 'Activando…' : 'Activar avisos'}
        </button>
      )}
    </section>
  );
}
