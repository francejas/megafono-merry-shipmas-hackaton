'use client';

import { useEffect, useState } from 'react';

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
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    detect(vapidPublicKey).then((s) => alive && setStatus(s));
    return () => {
      alive = false;
    };
  }, [vapidPublicKey]);

  async function enable() {
    if (!vapidPublicKey) return;
    setBusy(true);
    setMessage(null);
    try {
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
      const res = await fetch('/api/admin/push/subscribe', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(sub.toJSON()),
      });
      if (!res.ok) throw new Error(String(res.status));
      setStatus('on');
    } catch {
      setMessage('No pudimos activar los avisos. Probá de nuevo.');
    } finally {
      setBusy(false);
    }
  }

  async function disable() {
    setBusy(true);
    setMessage(null);
    try {
      const reg = await navigator.serviceWorker.getRegistration('/admin');
      const sub = await reg?.pushManager.getSubscription();
      if (sub) {
        await fetch('/api/admin/push/subscribe', {
          method: 'DELETE',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ endpoint: sub.endpoint }),
        });
        await sub.unsubscribe();
      }
      setStatus('off');
    } catch {
      setMessage('No pudimos desactivar los avisos. Probá de nuevo.');
    } finally {
      setBusy(false);
    }
  }

  const info: Partial<Record<Status, string>> = {
    checking: 'Revisando el estado de los avisos…',
    unsupported: 'Este navegador no admite avisos. Probá con Chrome, Edge o Safari actualizado.',
    'ios-install': 'En iPhone los avisos solo funcionan con la app instalada: tocá Compartir y elegí "Agregar a inicio". Después abrila desde el ícono.',
    blocked: 'Bloqueaste los avisos. Habilitalos desde los ajustes del navegador o de la app.',
    'no-key': 'Los avisos no están configurados en el servidor todavía.',
    on: 'Los avisos están activados en este dispositivo. Vas a recibir urgencias y pedidos de hablar con un admin.',
    off: 'Activá los avisos para enterarte de urgencias y coincidencias de patente.',
  };
  const disabled = busy || status !== 'off';

  return (
    <section className="rounded-xl border border-[var(--sal)] bg-white p-4">
      <h2 className="text-base font-bold">Avisos en este dispositivo</h2>
      <p className="mt-1 text-sm text-[var(--roca)]" aria-live="polite">
        {info[status]}
      </p>
      {message && (
        <p role="alert" className="mt-2 text-sm font-medium text-[var(--alerta)]">
          {message}
        </p>
      )}
      {status === 'on' ? (
        <button
          type="button"
          onClick={disable}
          disabled={busy}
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
