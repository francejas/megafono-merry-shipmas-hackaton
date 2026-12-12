'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

export type IgFormat = 'post' | 'carousel' | 'story';
export interface IgImage {
  id: string;
  /** Clave del derivado con marca de agua; si todavía no existe se muestra el original. */
  derivedKey: string | null;
  originalKey: string;
}

const CAPTION_MAX = 2200;
const CAROUSEL_MAX = 10;
const FORMATS: { id: IgFormat; label: string }[] = [
  { id: 'post', label: 'Post' },
  { id: 'carousel', label: 'Carrusel' },
  { id: 'story', label: 'Historia' },
];

const mediaUrl = (key: string) => `/api/admin/media/${key}`;

const ERRORS: Record<string, string> = {
  instagram_in_progress: 'Ya hay una publicación de Instagram en curso para este reporte.',
  no_images: 'Sin foto todavía no se puede publicar en Instagram.',
  carousel_needs_2: 'El carrusel necesita al menos 2 fotos.',
  instagram_not_configured: 'Instagram no está configurado.',
  not_approvable: 'Este reporte está oculto o unido a otro: no se puede publicar.',
};

export async function postInstagram(reportId: string, format: IgFormat, caption: string): Promise<string | null> {
  const res = await fetch(`/api/admin/reports/${reportId}/instagram`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ format, caption }),
  });
  if (res.status === 202) return null;
  const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
  if (res.status === 400 && body.error === 'invalid_body') return 'La descripción no puede quedar vacía.';
  // Límites de Instagram (2.200 caracteres, 30 hashtags): el servidor ya manda el texto para el admin.
  if (res.status === 400 && body.message) return body.message;
  return ERRORS[body.error ?? ''] ?? 'No pudimos publicar en Instagram.';
}

interface SheetProps {
  reportId: string;
  images: IgImage[];
  initialCaption: string;
  approved: boolean;
  onClose: () => void;
}

/** Hoja inferior para publicar en Instagram: formato, vista previa, descripción editable y confirmar. */
export function InstagramSheet({ reportId, images, initialCaption, approved, onClose }: SheetProps) {
  const router = useRouter();
  const [format, setFormat] = useState<IgFormat>('post');
  const [caption, setCaption] = useState(initialCaption);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const carouselOk = images.length >= 2;
  const used = format === 'carousel' ? images.slice(0, CAROUSEL_MAX) : images.slice(0, 1);
  const captionValid = caption.trim().length > 0 && caption.length <= CAPTION_MAX;
  const hasPending = used.some((m) => !m.derivedKey);

  async function publish() {
    setBusy(true);
    setError(null);
    try {
      const err = await postInstagram(reportId, format, caption);
      if (err) {
        setError(err);
        return;
      }
      router.refresh();
      onClose();
    } catch {
      setError('No hay conexión. Probá de nuevo.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-30 flex items-end justify-center bg-black/50" onClick={() => !busy && onClose()}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="ig-title"
        onClick={(e) => e.stopPropagation()}
        className="max-h-[92dvh] w-full max-w-2xl overflow-y-auto rounded-t-2xl bg-[var(--espuma)] px-4 pb-[calc(env(safe-area-inset-bottom)+1rem)] pt-4"
      >
        <div className="flex items-center justify-between">
          <h2 id="ig-title" className="text-lg font-bold">
            Publicar en Instagram
          </h2>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            disabled={busy}
            className="h-11 rounded-lg px-3 text-sm font-semibold underline underline-offset-2 disabled:opacity-50"
          >
            Cerrar
          </button>
        </div>

        <fieldset className="mt-3">
          <legend className="text-sm font-bold">Formato</legend>
          <div className="mt-1 grid grid-cols-3 gap-2">
            {FORMATS.map((f) => {
              const disabled = f.id === 'carousel' && !carouselOk;
              return (
                <label
                  key={f.id}
                  className={`flex h-12 cursor-pointer items-center justify-center rounded-lg border text-sm font-semibold has-[:checked]:bg-[var(--mar)] has-[:checked]:text-[var(--espuma)] has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 ${disabled ? 'cursor-not-allowed opacity-50' : ''} border-[var(--mar)]`}
                >
                  <input
                    type="radio"
                    name="ig-format"
                    value={f.id}
                    checked={format === f.id}
                    disabled={disabled}
                    onChange={() => setFormat(f.id)}
                    className="sr-only"
                  />
                  {f.label}
                </label>
              );
            })}
          </div>
          {!carouselOk && <p className="mt-1 text-xs text-[var(--roca)]">El carrusel necesita al menos 2 fotos.</p>}
        </fieldset>

        <section className="mt-4" aria-labelledby="ig-preview">
          <h3 id="ig-preview" className="text-sm font-bold">
            Se van a publicar {used.length} {used.length === 1 ? 'foto' : 'fotos'}
          </h3>
          <ul className="mt-2 flex gap-2 overflow-x-auto pb-1">
            {used.map((m, i) => (
              <li key={m.id} className="w-28 shrink-0">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={mediaUrl(m.derivedKey ?? m.originalKey)}
                  alt={`Foto ${i + 1} para Instagram`}
                  className="aspect-square w-full rounded-lg object-cover"
                />
              </li>
            ))}
          </ul>
          {hasPending && (
            <p className="mt-1 text-xs text-[var(--roca)]">Se publicará con marca de agua (todavía se está generando).</p>
          )}
        </section>

        <div className="mt-4">
          <label htmlFor="ig-caption" className="text-sm font-bold">
            Descripción
          </label>
          <textarea
            id="ig-caption"
            rows={8}
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
            disabled={format === 'story'}
            className="mt-1 w-full rounded-lg border border-[var(--sal)] bg-white p-3 text-base disabled:opacity-50"
          />
          <p className={`text-xs ${caption.length > CAPTION_MAX ? 'font-bold text-[var(--alerta)]' : 'text-[var(--roca)]'}`}>
            {caption.length} / {CAPTION_MAX}
            {format === 'story' ? ' · Las historias no llevan descripción' : ''}
          </p>
        </div>

        {!approved && (
          <p className="mt-3 rounded-lg bg-white p-3 text-sm">Este reporte todavía no está aprobado: al publicar se aprueba en el mismo paso.</p>
        )}
        <p role="alert" className="mt-2 min-h-5 text-sm font-medium text-[var(--alerta)]">
          {error}
        </p>
        <button
          type="button"
          onClick={publish}
          disabled={busy || !captionValid || used.length === 0}
          className="mt-1 h-12 w-full rounded-lg bg-[var(--baliza)] text-base font-bold text-[var(--mar)] disabled:opacity-60"
        >
          {busy ? 'Publicando…' : 'Publicar'}
        </button>
      </div>
    </div>
  );
}

/** Crea una publicación nueva con el mismo formato y descripción que una que falló. */
export function RetryInstagramButton({ reportId, format, caption }: { reportId: string; format: IgFormat; caption: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function retry() {
    setBusy(true);
    setError(null);
    try {
      const err = await postInstagram(reportId, format, caption);
      if (err) setError(err);
      else router.refresh();
    } catch {
      setError('No hay conexión. Probá de nuevo.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        type="button"
        onClick={retry}
        disabled={busy}
        className="mt-1 h-11 rounded-lg border border-[var(--mar)] px-3 text-sm font-semibold disabled:opacity-50"
      >
        {busy ? 'Reintentando…' : 'Reintentar'}
      </button>
      {error && (
        <p role="alert" className="text-xs font-medium text-[var(--alerta)]">
          {error}
        </p>
      )}
    </>
  );
}
