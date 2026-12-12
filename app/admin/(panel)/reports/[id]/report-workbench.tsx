'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { InstagramSheet } from './instagram-sheet';

export interface MediaView {
  id: string;
  kind: 'image' | 'video' | 'audio';
  originalKey: string;
  derivedKey: string | null;
  excluded: boolean;
  foreignWatermark: boolean;
}

interface Props {
  reportId: string;
  summary: string;
  originalText: string;
  media: MediaView[];
  approved: boolean;
  channelText: string;
  canRetryChannel: boolean;
  instagramCaption: string;
  instagramConfigured: boolean;
  children?: React.ReactNode;
}

const mediaUrl = (key: string) => `/api/admin/media/${key}`;

async function api(path: string, method: 'POST' | 'PATCH', body?: unknown) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return res;
}

export function ReportWorkbench({
  reportId,
  summary: initialSummary,
  originalText: initialOriginal,
  media,
  approved,
  channelText,
  canRetryChannel,
  instagramCaption,
  instagramConfigured,
  children,
}: Props) {
  const router = useRouter();
  const [summary, setSummary] = useState(initialSummary);
  const [original, setOriginal] = useState(initialOriginal);
  const [showText, setShowText] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [igOpen, setIgOpen] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const igImages = media.filter((m) => m.kind === 'image' && !m.excluded);
  const igReason = !instagramConfigured
    ? 'Instagram no está configurado'
    : igImages.length === 0
      ? 'Sin foto todavía no se puede publicar en Instagram'
      : null;

  const dirty = summary !== initialSummary || original !== initialOriginal;
  const summaryValid = summary.trim().length > 0 && summary.trim().length <= 500;

  async function run(name: string, fn: () => Promise<string | null>) {
    setBusy(name);
    setMessage(null);
    try {
      const error = await fn();
      if (error) setMessage({ kind: 'error', text: error });
    } catch {
      setMessage({ kind: 'error', text: 'No hay conexión. Probá de nuevo.' });
    } finally {
      setBusy(null);
    }
  }

  const save = async (): Promise<string | null> => {
    const res = await api(`/api/admin/reports/${reportId}`, 'PATCH', { summary, originalText: original });
    if (!res.ok) return res.status === 400 ? 'El resumen tiene que tener entre 1 y 500 caracteres.' : 'No pudimos guardar los cambios.';
    router.refresh();
    return null;
  };

  const saveClick = () =>
    run('save', async () => {
      const err = await save();
      if (!err) setMessage({ kind: 'ok', text: 'Cambios guardados.' });
      return err;
    });

  const toggleMedia = (m: MediaView) =>
    run(`media-${m.id}`, async () => {
      const res = await api(`/api/admin/reports/${reportId}`, 'PATCH', m.excluded ? { includeMediaIds: [m.id] } : { excludeMediaIds: [m.id] });
      if (!res.ok) return 'No pudimos actualizar el archivo.';
      router.refresh();
      return null;
    });

  const approve = () =>
    run('approve', async () => {
      if (dirty) {
        const err = await save();
        if (err) return err;
      }
      const res = await api(`/api/admin/reports/${reportId}/approve`, 'POST');
      if (res.status === 409) return 'Este reporte está oculto o unido a otro: no se puede aprobar.';
      if (!res.ok) return 'No pudimos aprobar el reporte.';
      setMessage({ kind: 'ok', text: 'Reporte aprobado.' });
      router.refresh();
      return null;
    });

  const retry = () =>
    run('retry', async () => {
      const res = await api(`/api/admin/reports/${reportId}/channel/retry`, 'POST');
      if (res.status === 409) return 'La publicación del Canal ya no se puede reintentar.';
      if (!res.ok) return 'No pudimos reintentar el Canal.';
      const body = (await res.json().catch(() => ({}))) as { outcome?: string; message?: string };
      router.refresh();
      // Una publicación que quedó "publicando" pudo haber salido: primero hay que revisar el Canal.
      if (body.outcome === 'unconfirmed') return body.message ?? 'No se pudo confirmar. Revisá el Canal antes de reintentar.';
      setMessage({ kind: 'ok', text: 'Canal en cola otra vez.' });
      return null;
    });

  const copy = () =>
    run('copy', async () => {
      if (!navigator.clipboard?.writeText) {
        setShowText(true);
        return 'Tu navegador no permite copiar. Mantené apretado el texto para copiarlo.';
      }
      await navigator.clipboard.writeText(channelText);
      setMessage({ kind: 'ok', text: 'Copiado.' });
      return null;
    });

  const field = 'mt-1 w-full rounded-lg border border-[var(--sal)] bg-white p-3 text-base';
  const secondary = 'h-12 rounded-lg border border-[var(--mar)] px-4 text-sm font-semibold disabled:opacity-50';

  return (
    <div className="flex flex-1 flex-col gap-5 px-4 py-4 pb-[calc(env(safe-area-inset-bottom)+9rem)]">
      <section>
        <label htmlFor="summary" className="text-sm font-bold">
          Resumen
        </label>
        <textarea id="summary" rows={3} maxLength={500} value={summary} onChange={(e) => setSummary(e.target.value)} className={field} />
        <label htmlFor="original" className="mt-3 block text-sm font-bold">
          Texto original
        </label>
        <textarea id="original" rows={6} maxLength={4000} value={original} onChange={(e) => setOriginal(e.target.value)} className={field} />
        <button
          type="button"
          onClick={saveClick}
          disabled={!dirty || !summaryValid || busy !== null}
          className="mt-3 h-11 rounded-lg bg-[var(--mar)] px-4 text-sm font-bold text-[var(--espuma)] disabled:opacity-50"
        >
          {busy === 'save' ? 'Guardando…' : 'Guardar cambios'}
        </button>
      </section>

      {media.length > 0 && (
        <section aria-labelledby="media-title">
          <h2 id="media-title" className="text-sm font-bold">
            Archivos
          </h2>
          <ul className="mt-2 grid grid-cols-1 gap-3">
            {media.map((m, i) => (
              <li key={m.id} className="rounded-xl border border-[var(--sal)] bg-white p-3">
                <div className={m.excluded ? 'opacity-40' : undefined}>
                  <MediaPreview m={m} label={`Archivo ${i + 1}`} />
                </div>
                {m.foreignWatermark && (
                  <p className="mt-2 text-xs font-medium text-[var(--alerta)]">Puede tener una marca de agua ajena.</p>
                )}
                <button
                  type="button"
                  onClick={() => toggleMedia(m)}
                  disabled={busy !== null}
                  aria-pressed={m.excluded}
                  className="mt-2 h-11 w-full rounded-lg border border-[var(--roca)] text-sm font-semibold disabled:opacity-50"
                >
                  {busy === `media-${m.id}` ? 'Guardando…' : m.excluded ? `Incluir archivo ${i + 1}` : `Excluir archivo ${i + 1}`}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {showText && (
        <section>
          <label htmlFor="channel-text" className="text-sm font-bold">
            Texto para el Canal
          </label>
          <textarea id="channel-text" readOnly rows={8} value={channelText} className={field} />
        </section>
      )}

      {children}

      {igOpen && (
        <InstagramSheet
          reportId={reportId}
          images={igImages.map((m) => ({ id: m.id, derivedKey: m.derivedKey, originalKey: m.originalKey }))}
          initialCaption={instagramCaption}
          approved={approved}
          onClose={() => setIgOpen(false)}
        />
      )}

      {/* Barra de acciones al alcance del pulgar. */}
      <div className="fixed inset-x-0 bottom-0 z-20 mx-auto max-w-2xl border-t border-[var(--sal)] bg-[var(--espuma)] px-4 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] pt-3">
        <p
          role={message?.kind === 'error' ? 'alert' : 'status'}
          className={`mb-2 min-h-5 text-sm font-medium ${message?.kind === 'error' ? 'text-[var(--alerta)]' : 'text-[var(--roca)]'}`}
        >
          {message?.text}
        </p>
        {igReason && <p className="mb-2 text-xs text-[var(--roca)]">{igReason}.</p>}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={approve}
            disabled={approved || busy !== null}
            className="h-12 min-w-32 flex-1 rounded-lg bg-[var(--baliza)] px-4 text-base font-bold text-[var(--mar)] disabled:opacity-60"
          >
            {approved ? 'Aprobado' : busy === 'approve' ? 'Aprobando…' : 'Aprobar'}
          </button>
          <button type="button" onClick={copy} disabled={busy !== null} className={secondary}>
            Copiar para Canal
          </button>
          <button
            type="button"
            onClick={() => setIgOpen(true)}
            disabled={igReason !== null || busy !== null}
            className={secondary}
          >
            Publicar en Instagram
          </button>
          {canRetryChannel && (
            <button type="button" onClick={retry} disabled={busy !== null} className={secondary}>
              {busy === 'retry' ? 'Reintentando…' : 'Reintentar Canal'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** Foto entera, sin recortar (puede tener una patente en el borde). Al tocarla se abre en grande. */
function ZoomableImage({ src, alt }: { src: string; alt: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button
        type="button"
        onClick={() => dialog.current?.showModal()}
        aria-label={`Ver ${alt}, en grande`}
        className="block w-full cursor-zoom-in overflow-hidden rounded-lg bg-[var(--mar)]"
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt={alt} loading="lazy" className="aspect-[4/3] w-full object-contain" />
      </button>
      <dialog
        ref={dialog}
        aria-label={alt}
        // Tocar el fondo (fuera de la foto) también la cierra.
        onClick={(e) => e.target === e.currentTarget && dialog.current?.close()}
        className="m-auto max-h-none max-w-none bg-transparent p-0 backdrop:bg-[var(--mar)]/90"
      >
        <div className="flex flex-col items-end gap-2 p-2">
          <button
            type="button"
            onClick={() => dialog.current?.close()}
            className="h-11 rounded-lg bg-[var(--espuma)] px-4 text-sm font-bold text-[var(--mar)]"
          >
            Cerrar
          </button>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={src} alt={alt} className="max-h-[85dvh] max-w-[94vw] rounded-lg object-contain" />
        </div>
      </dialog>
    </>
  );
}

export function MediaPreview({ m, label }: { m: MediaView; label: string }) {
  if (m.kind === 'audio') {
    return <audio controls src={mediaUrl(m.originalKey)} aria-label={`${label}, audio`} className="w-full" />;
  }
  if (m.kind === 'video') {
    return <video controls preload="metadata" src={mediaUrl(m.originalKey)} aria-label={`${label}, video`} className="w-full rounded-lg" />;
  }
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <figure>
        <ZoomableImage src={mediaUrl(m.originalKey)} alt={`${label}, original`} />
        <figcaption className="mt-1 text-xs text-[var(--roca)]">Original</figcaption>
      </figure>
      <figure>
        {m.derivedKey ? (
          <ZoomableImage src={mediaUrl(m.derivedKey)} alt={`${label}, con marca de agua`} />
        ) : (
          <div className="flex aspect-[4/3] items-center justify-center rounded-lg border border-dashed border-[var(--sal)] p-2 text-center text-xs text-[var(--roca)]">
            Se genera al aprobar
          </div>
        )}
        <figcaption className="mt-1 text-xs text-[var(--roca)]">Con marca de agua</figcaption>
      </figure>
    </div>
  );
}
