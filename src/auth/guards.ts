import { redirect } from 'next/navigation';
import { headers as nextHeaders } from 'next/headers';
import { auth } from '@/src/auth/auth';
import { env } from '@/src/config/env';

export class UnauthorizedError extends Error {
  constructor() {
    super('unauthorized');
    this.name = 'UnauthorizedError';
  }
}

/** Exige sesión de admin. Es la barrera real de los route handlers. */
export async function requireAdmin(headers: Headers): Promise<{ userId: string }> {
  const session = await auth.api.getSession({ headers });
  if (!session) throw new UnauthorizedError();
  return { userId: session.user.id };
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Anti-CSRF: los métodos que cambian estado exigen un Origin igual al de PUBLIC_BASE_URL. */
function hasAllowedOrigin(req: Request): boolean {
  if (SAFE_METHODS.has(req.method.toUpperCase())) return true;
  return req.headers.get('origin') === new URL(env.PUBLIC_BASE_URL).origin;
}

/**
 * Envuelve un route handler: Origin ajeno o ausente en métodos de escritura da `403 { error: 'forbidden_origin' }`
 * y la falta de sesión da `401 { error: 'unauthorized' }`.
 */
export function withAdmin<Args extends unknown[]>(
  handler: (req: Request, admin: { userId: string }, ...rest: Args) => Promise<Response>,
) {
  return async (req: Request, ...rest: Args): Promise<Response> => {
    if (!hasAllowedOrigin(req)) return Response.json({ error: 'forbidden_origin' }, { status: 403 });
    let admin: { userId: string };
    try {
      admin = await requireAdmin(req.headers);
    } catch (e) {
      if (e instanceof UnauthorizedError) return Response.json({ error: 'unauthorized' }, { status: 401 });
      throw e;
    }
    return handler(req, admin, ...rest);
  };
}

/** Guard del layout del panel: sin sesión redirige al login. */
export async function requirePanelSession(headers: Headers): Promise<{ userId: string }> {
  try {
    return await requireAdmin(headers);
  } catch (e) {
    if (e instanceof UnauthorizedError) redirect('/admin/login');
    throw e;
  }
}

/** Guard de la pantalla de login: con sesión vigente redirige al panel. */
export async function redirectIfSignedIn(headers: Headers): Promise<void> {
  const session = await auth.api.getSession({ headers });
  if (session) redirect('/admin');
}

/**
 * Para Server Components del panel que leen datos: llamarla DENTRO de un <Suspense> (cacheComponents)
 * como primera línea. El redirect del layout es solo la primera barrera de UX: en Next 16 las páginas
 * se renderizan y se piden por separado del layout, así que cada página debe llamar a esta función.
 */
export async function getAdminContext(): Promise<{ userId: string }> {
  return requirePanelSession(await nextHeaders());
}
