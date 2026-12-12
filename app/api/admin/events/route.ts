import { withAdmin } from '@/src/auth/guards';
import { subscribeEvents } from '@/src/events/listen';

const HEARTBEAT_MS = 25_000;

/** SSE del panel: un evento por cambio (solo ids y tipo) y un comentario de latido cada 25 s. */
export const GET = withAdmin(async (req) => {
  const encoder = new TextEncoder();
  let cleanup = () => {};
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (chunk: string) => {
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          cleanup();
        }
      };
      const heartbeat = setInterval(() => send(': ping\n\n'), HEARTBEAT_MS);
      let unsubscribe = () => {};
      let closed = false;
      cleanup = () => {
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
        cleanup = () => {};
        try {
          controller.close();
        } catch {
          // ya cerrado
        }
      };
      req.signal.addEventListener('abort', () => cleanup(), { once: true });
      send('retry: 3000\n\n: conectado\n\n');
      const unsub = await subscribeEvents((e) => send(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`));
      // Si el cliente se fue mientras se suscribía, la baja real se hace acá.
      if (closed || req.signal.aborted) unsub();
      else unsubscribe = unsub;
      if (req.signal.aborted) cleanup();
    },
    cancel() {
      cleanup();
    },
  });
  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    },
  });
});
