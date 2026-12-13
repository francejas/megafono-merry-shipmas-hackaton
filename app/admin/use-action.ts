import { useState } from 'react';

/** Pedido a la API del panel, con cuerpo JSON opcional. Devuelve la respuesta tal cual: cada acción lee su estado. */
export const sendJson = (path: string, method: 'POST' | 'PATCH' | 'DELETE', body?: unknown): Promise<Response> =>
  fetch(path, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });

/** Una acción a la vez: `busy` es el nombre de la que está corriendo. */
export function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  /** La acción devuelve el texto de su error, o nada si salió bien. Si lanza, se muestra `failure`. */
  async function run(name: string, action: () => Promise<string | void>, failure = 'No hay conexión. Probá de nuevo.') {
    setBusy(name);
    setError(null);
    try {
      setError((await action()) ?? null);
    } catch {
      setError(failure);
    } finally {
      setBusy(null);
    }
  }

  return { busy, error, run };
}
