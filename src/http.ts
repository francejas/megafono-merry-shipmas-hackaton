import { z } from 'zod';

/**
 * Rechazo con respuesta propia: se lanza desde cualquier capa y `withAdmin` lo contesta. Dentro de una
 * transacción, además, la revierte.
 */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: { error: string; [detail: string]: string },
  ) {
    super(body.error);
    this.name = 'HttpError';
  }
}

export const notFound = () => new HttpError(404, { error: 'not_found' });

/** Segundo argumento de los route handlers bajo `[id]`. */
export type IdContext = { params: Promise<{ id: string }> };

export async function parseId(ctx: IdContext): Promise<string> {
  const id = z.uuid().safeParse((await ctx.params).id);
  if (!id.success) throw notFound();
  return id.data;
}

export async function parseBody<T>(req: Request, schema: z.ZodType<T>): Promise<T> {
  const body = schema.safeParse(await req.json().catch(() => undefined));
  if (!body.success) throw new HttpError(400, { error: 'invalid_body' });
  return body.data;
}
