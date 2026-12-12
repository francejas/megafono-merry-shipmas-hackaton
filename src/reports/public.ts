import { cache } from 'react';
import { and, asc, desc, eq, gte, inArray, isNotNull } from 'drizzle-orm';
import { db } from '@/src/db/client';
import { contacts, reportMedia, reports, type Report, type ReportStatus } from '@/src/db/schema';
import { asksContactConsent, type Category } from '@/src/domain/categories';
import { publishesOriginal } from '@/src/domain/texts';

export type PublicStatus = 'visible' | 'approved' | 'resolved';
export const PUBLIC_STATUSES: PublicStatus[] = ['visible', 'approved', 'resolved'];
export const PUBLIC_LIST_LIMIT = 500;

export type PublicReport = {
  id: string;
  category: Category;
  subtype?: string;
  status: PublicStatus;
  lat: number | null;
  lng: number | null;
  summary: string;
  occurredAt?: string;
  originalText?: string;
  mediaUrls: string[];
  contactPhone?: string;
  resolved: boolean;
};

export type PublicMediaRow = { derivedKey: string | null; excluded: boolean };

const isPublicStatus = (s: ReportStatus): s is PublicStatus => (PUBLIC_STATUSES as string[]).includes(s);
const isApproved = (s: ReportStatus) => s === 'approved' || s === 'resolved';
/**
 * El original sale solo si un admin aprobó el reporte (R26): `approvedAt` además del estado. Un `visible` que el
 * vecino dio por resuelto pasa a `resolved` sin haber pasado por "Aprobar", y su original no se publica.
 */
const originalIsPublic = (r: Report) => isApproved(r.status) && r.approvedAt !== null;

/** Condición SQL de la media que se sirve por /media/:key (requiere el join con reports). La usan la ruta de media y la carga de media de la API pública. */
export const publicMediaCondition = () =>
  and(
    isNotNull(reportMedia.derivedKey),
    eq(reportMedia.excluded, false),
    eq(reports.mediaApproved, true),
    inArray(reports.status, ['approved', 'resolved']),
  );

/** Puro: arma la vista pública. `media` debe venir ya filtrada por publicMediaCondition y ordenada por (createdAt, id); acá se revalida por defensa. */
export function toPublicReport(
  r: Report,
  media: PublicMediaRow[],
  contactPhone: string | null = null,
): PublicReport {
  if (!isPublicStatus(r.status)) throw new Error(`Estado no público: ${r.status}`);
  const approved = isApproved(r.status);
  const category = r.category as Category;
  const out: PublicReport = {
    id: r.id,
    category,
    status: r.status,
    lat: r.lat,
    lng: r.lng,
    summary: r.summary ?? '',
    mediaUrls:
      approved && r.mediaApproved
        ? media.filter((m) => m.derivedKey && !m.excluded).map((m) => `/media/${m.derivedKey}`)
        : [],
    resolved: r.status === 'resolved',
  };
  if (r.subtype) out.subtype = r.subtype;
  if (r.occurredAt) out.occurredAt = r.occurredAt.toISOString();
  if (originalIsPublic(r) && publishesOriginal({ originalConsent: r.originalConsent, originalText: r.originalText ?? undefined })) out.originalText = r.originalText!;
  if (asksContactConsent(category) && r.contactPublicConsent && contactPhone) out.contactPhone = contactPhone;
  return out;
}

async function load(rows: { report: Report; phone: string | null }[]): Promise<PublicReport[]> {
  if (rows.length === 0) return [];
  const media = await db
    .select({ reportId: reportMedia.reportId, derivedKey: reportMedia.derivedKey, excluded: reportMedia.excluded })
    .from(reportMedia)
    .innerJoin(reports, eq(reports.id, reportMedia.reportId))
    .where(
      and(
        inArray(
          reportMedia.reportId,
          rows.map((x) => x.report.id),
        ),
        publicMediaCondition(),
      ),
    )
    .orderBy(asc(reportMedia.createdAt), asc(reportMedia.id));
  const by = new Map<string, PublicMediaRow[]>();
  for (const m of media) by.set(m.reportId, [...(by.get(m.reportId) ?? []), m]);
  return rows.map(({ report, phone }) => toPublicReport(report, by.get(report.id) ?? [], phone));
}

/** Igual que la lista pública, con la fecha de alta de cada reporte (para filtrar por fecha en el mapa). */
export async function listPublicEntries(
  f: { category?: Category; since?: Date } = {},
): Promise<{ report: PublicReport; createdAt: string }[]> {
  const rows = await db
    .select({ report: reports, phone: contacts.phone })
    .from(reports)
    .innerJoin(contacts, eq(contacts.id, reports.contactId))
    .where(
      and(
        inArray(reports.status, PUBLIC_STATUSES),
        isNotNull(reports.lat),
        isNotNull(reports.lng),
        f.category ? eq(reports.category, f.category) : undefined,
        f.since ? gte(reports.createdAt, f.since) : undefined,
      ),
    )
    .orderBy(desc(reports.createdAt), desc(reports.id))
    .limit(PUBLIC_LIST_LIMIT);
  const loaded = await load(rows);
  return rows.map((x, i) => ({ report: loaded[i]!, createdAt: x.report.createdAt.toISOString() }));
}

export async function listPublicReports(f: { category?: Category; since?: Date } = {}): Promise<PublicReport[]> {
  return (await listPublicEntries(f)).map((e) => e.report);
}

export type PublicReportDetail = PublicReport & { createdAt: string };

/** Un reporte público por id, con o sin coordenadas. `null` si no existe o no es público. Memoizado por request (cache de React). */
export const getPublicReport = cache(async (id: string): Promise<PublicReportDetail | null> => {
  const [row] = await db
    .select({ report: reports, phone: contacts.phone })
    .from(reports)
    .innerJoin(contacts, eq(contacts.id, reports.contactId))
    .where(and(eq(reports.id, id), inArray(reports.status, PUBLIC_STATUSES)))
    .limit(1);
  return row ? { ...(await load([row]))[0]!, createdAt: row.report.createdAt.toISOString() } : null;
});
