'use client';

import { useEffect, useState } from 'react';
import type { ChannelState } from '@/src/publish/channel/state';

const STATUS_LABEL: Record<ChannelState['status'], string> = {
  connected: 'Conectado',
  qr: 'Esperando que escanees el QR',
  disconnected: 'Desconectado',
};

type FlagKey = 'autoPublishVehicleTheft' | 'channelSendImages';

function Toggle({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  disabled: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex min-h-14 items-start gap-3 rounded-xl border border-[var(--sal)] bg-white p-4">
      <input
        type="checkbox"
        role="switch"
        className="mt-1 size-5 shrink-0 accent-[var(--mar)]"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>
        <span className="block text-sm font-bold">{label}</span>
        <span className="block text-xs text-[var(--roca)]">{hint}</span>
      </span>
    </label>
  );
}

/** Estado del Canal: consulta cada 3 s mientras no esté conectado. El QR llega ya renderizado por el servidor. */
export function ChannelPanel({ initial }: { initial: ChannelState }) {
  const [state, setState] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const connected = state.status === 'connected';

  useEffect(() => {
    if (connected) return;
    const id = setInterval(async () => {
      try {
        const res = await fetch('/api/admin/channel/status', { cache: 'no-store' });
        if (res.ok) setState((await res.json()) as ChannelState);
      } catch {
        // se reintenta en el próximo ciclo
      }
    }, 3000);
    return () => clearInterval(id);
  }, [connected]);

  async function setFlag(key: FlagKey, value: boolean) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/settings', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ [key]: value }),
      });
      if (!res.ok) throw new Error();
      setState((s) => ({ ...s, [key]: value }));
    } catch {
      setError('No se pudo guardar el cambio. Probá de nuevo.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <section className="rounded-xl border border-[var(--sal)] bg-white p-4 [border-left:6px_solid_var(--rail)]" style={{ '--rail': connected ? 'var(--mar)' : 'var(--baliza)' } as React.CSSProperties}>
        <h2 className="text-base font-bold">Canal de WhatsApp</h2>
        <p className="mt-1 text-sm" role="status">
          {STATUS_LABEL[state.status]}
        </p>
        {!state.configured && (
          <p className="mt-2 text-sm text-[var(--alerta)]">
            Falta configurar CHANNEL_JID: sin eso no se puede publicar en el Canal.
          </p>
        )}
        {state.lastSentLabel && (
          <p className="mt-1 text-xs text-[var(--roca)]">
            Último envío: {state.lastSentLabel}
          </p>
        )}
        {state.status === 'qr' && state.qrDataUrl && (
          <div className="mt-4 flex flex-col items-center gap-2">
            {/* data URL generada en el servidor: next/image no aporta nada acá */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={state.qrDataUrl} alt="Código QR para vincular el celular del Canal" width={256} height={256} className="rounded-lg border border-[var(--sal)]" />
            <p className="text-center text-xs text-[var(--roca)]">
              En el celular del Canal: WhatsApp → Dispositivos vinculados → Vincular un dispositivo.
            </p>
          </div>
        )}
      </section>

      <Toggle
        label="Publicar robos urgentes sin aprobación"
        hint="Robos de moto o auto con patente, urgentes y sin datos sensibles salen solos al Canal, solo con texto."
        checked={state.autoPublishVehicleTheft}
        disabled={busy}
        onChange={(v) => setFlag('autoPublishVehicleTheft', v)}
      />
      <Toggle
        label="Enviar imágenes al Canal"
        hint="Prendelo solo si ya comprobaste que la imagen sale. Apagado, el Canal recibe el texto con el link."
        checked={state.channelSendImages}
        disabled={busy}
        onChange={(v) => setFlag('channelSendImages', v)}
      />
      {error && (
        <p role="alert" className="text-sm text-[var(--alerta)]">
          {error}
        </p>
      )}

      <aside className="rounded-xl border border-[var(--alerta)] p-4 text-sm">
        <h2 className="font-bold">Antes de usar el Canal</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>El Canal usa una librería no oficial de WhatsApp: existe el riesgo de que bloqueen el número.</li>
          <li>Si pasa, el botón &quot;Copiar para Canal&quot; de cada reporte sigue funcionando como respaldo.</li>
          <li>El celular tiene que conectarse a WhatsApp al menos una vez cada 14 días, o se desvincula.</li>
        </ul>
      </aside>
    </>
  );
}
