import { z } from 'zod';
import { CATEGORIES } from '@/src/domain/categories';
import { listPublicReports } from '@/src/reports/public';

const NO_STORE = { 'cache-control': 'no-store' };

// Solo fecha (YYYY-MM-DD) o fecha y hora ISO 8601.
const ISO = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/;

const category = z.enum(CATEGORIES);
const since = z
  .string()
  .regex(ISO)
  .transform((s) => new Date(s))
  .refine((d) => !Number.isNaN(d.getTime()));

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });

export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;
  const rawCat = sp.get('category');
  const rawSince = sp.get('since');

  const cat = rawCat === null ? undefined : category.safeParse(rawCat);
  if (cat && !cat.success) return json({ error: 'invalid_category' }, 400);
  const sin = rawSince === null ? undefined : since.safeParse(rawSince);
  if (sin && !sin.success) return json({ error: 'invalid_since' }, 400);

  const reports = await listPublicReports({ category: cat?.data, since: sin?.data });
  return json({ reports });
}
