import { cache } from 'react';
import { and, asc, desc, eq, gte, inArray, isNotNull } from 'drizzle-orm';
import { db } from '@/src/db/client';
import { contacts, reportMedia, reports, type Report, type ReportStatus } from '@/src/db/schema';
import { asksContactConsent, type Category } from '@/src/domain/categories';
import { APPROVED_OR_RESOLVED, PUBLIC_STATUSES, type PublicStatus } from '@/src/domain/report-status';
import { publishesOriginal } from '@/src/domain/texts';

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

const isOneOf = <S extends ReportStatus>(statuses: readonly S[], s: ReportStatus): s is S =>
  (statuses as readonly ReportStatus[]).includes(s);

/** Condición SQL de la media que se sirve por /media/:key (requiere el join con reports). La usan la ruta de media y la carga de media de la API pública. */
export const publicMediaCondition = () =>
  and(
    isNotNull(reportMedia.derivedKey),
    eq(reportMedia.excluded, false),
    eq(reports.mediaApproved, true),
    inArray(reports.status, APPROVED_OR_RESOLVED),
  );

/** Puro: arma la vista pública. `media` debe venir ya filtrada por publicMediaCondition y ordenada por (createdAt, id); acá se revalida por defensa. */
export function toPublicReport(
  r: Report,
  media: PublicMediaRow[],
  contactPhone: string | null = null,
): PublicReport {
  if (!isOneOf(PUBLIC_STATUSES, r.status)) throw new Error(`Estado no público: ${r.status}`);
  const approved = isOneOf(APPROVED_OR_RESOLVED, r.status);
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
  // El original sale solo si un admin aprobó el reporte (R26): un `visible` que el vecino dio por resuelto pasa a
  // `resolved` sin haber pasado por "Aprobar", y su original no se publica.
  if (approved && r.approvedAt && publishesOriginal({ originalConsent: r.originalConsent, originalText: r.originalText ?? undefined })) out.originalText = r.originalText!;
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

type ListFilter = { category?: Category; since?: Date };

/** Qué reportes salen en la lista pública y en el mapa. */
const listCondition = (f: ListFilter = {}) =>
  and(
    inArray(reports.status, PUBLIC_STATUSES),
    isNotNull(reports.lat),
    isNotNull(reports.lng),
    f.category ? eq(reports.category, f.category) : undefined,
    f.since ? gte(reports.createdAt, f.since) : undefined,
  );
const NEWEST_FIRST = [desc(reports.createdAt), desc(reports.id)];

export async function listPublicReports(f: ListFilter = {}): Promise<PublicReport[]> {
  const rows = await db
    .select({ report: reports, phone: contacts.phone })
    .from(reports)
    .innerJoin(contacts, eq(contacts.id, reports.contactId))
    .where(listCondition(f))
    .orderBy(...NEWEST_FIRST)
    .limit(PUBLIC_LIST_LIMIT);
  return load(rows);
}

/** Los mismos reportes que `listPublicReports`, solo con lo que dibuja el mapa de la portada. */
export async function listMapPins() {
  const rows = await db
    .select({
      id: reports.id,
      category: reports.category,
      subtype: reports.subtype,
      status: reports.status,
      lat: reports.lat,
      lng: reports.lng,
      summary: reports.summary,
      createdAt: reports.createdAt,
    })
    .from(reports)
    .where(listCondition())
    .orderBy(...NEWEST_FIRST)
    .limit(PUBLIC_LIST_LIMIT);
  return rows.map(({ status, ...r }) => ({
    ...r,
    category: r.category as Category,
    subtype: r.subtype ?? undefined,
    lat: r.lat!,
    lng: r.lng!,
    summary: r.summary ?? '',
    resolved: status === 'resolved',
    createdAt: r.createdAt.toISOString(),
  }));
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
