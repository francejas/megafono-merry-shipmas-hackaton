import { redirect } from 'next/navigation';
import { headers as nextHeaders } from 'next/headers';
import { auth } from '@/src/auth/auth';
import { env } from '@/src/config/env';
import { HttpError } from '@/src/http';

/** El admin de la sesión, o null si no hay. */
export async function getAdmin(headers: Headers): Promise<{ userId: string } | null> {
  const session = await auth.api.getSession({ headers });
  return session && { userId: session.user.id };
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Anti-CSRF: los métodos que cambian estado exigen un Origin igual al de PUBLIC_BASE_URL. */
function hasAllowedOrigin(req: Request): boolean {
  if (SAFE_METHODS.has(req.method.toUpperCase())) return true;
  return req.headers.get('origin') === new URL(env.PUBLIC_BASE_URL).origin;
}

/**
 * Envuelve un route handler: Origin ajeno o ausente en métodos de escritura da `403 { error: 'forbidden_origin' }`
 * y la falta de sesión da `401 { error: 'unauthorized' }`. Un `HttpError` del handler sale como su respuesta.
 */
export function withAdmin<Args extends unknown[]>(
  handler: (req: Request, admin: { userId: string }, ...rest: Args) => Promise<Response>,
) {
  return async (req: Request, ...rest: Args): Promise<Response> => {
    if (!hasAllowedOrigin(req)) return Response.json({ error: 'forbidden_origin' }, { status: 403 });
    const admin = await getAdmin(req.headers);
    if (!admin) return Response.json({ error: 'unauthorized' }, { status: 401 });
    try {
      return await handler(req, admin, ...rest);
    } catch (e) {
      if (e instanceof HttpError) return Response.json(e.body, { status: e.status });
      throw e;
    }
  };
}

/** Guard del layout del panel: sin sesión redirige al login. */
export async function requirePanelSession(headers: Headers): Promise<{ userId: string }> {
  return (await getAdmin(headers)) ?? redirect('/admin/login');
}

/** Guard de la pantalla de login: con sesión vigente redirige al panel. */
export async function redirectIfSignedIn(headers: Headers): Promise<void> {
  if (await getAdmin(headers)) redirect('/admin');
}

/**
 * Para Server Components del panel que leen datos: llamarla DENTRO de un <Suspense> (cacheComponents)
 * como primera línea. El redirect del layout es solo la primera barrera de UX: en Next 16 las páginas
 * se renderizan y se piden por separado del layout, así que cada página debe llamar a esta función.
 */
export async function getAdminContext(): Promise<{ userId: string }> {
  return requirePanelSession(await nextHeaders());
}
