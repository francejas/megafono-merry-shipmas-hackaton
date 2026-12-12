import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, sql } from 'drizzle-orm';
import { env } from '@/src/config/env';
import { db } from '@/src/db/client';
import {
  conversations,
  messages,
  publications,
  reportMedia,
  reports,
  type MediaKind,
  type Report,
} from '@/src/db/schema';
import { asksContactConsent, matchesPlates, type Category } from '@/src/domain/categories';
import type { ConvDraft } from '@/src/domain/conversation';
import { publicZone } from '@/src/domain/geo';
import { scrubPublicText } from '@/src/domain/public-text';
import { normalizePlate } from '@/src/domain/plates';
import { notifyEvent } from '@/src/events/notify';
import { isUrgent } from '@/src/domain/urgency';
import { QUEUES, enqueueJob, type QueueName } from '@/src/jobs/boss';
import { getFlag } from '@/src/publish/channel/settings';

/** Estados de un reporte "activo": todavía no resuelto, oculto ni unido a otro. */
export const ACTIVE_STATUSES = ['visible', 'approved', 'held'] as const;

export interface ReportConsent {
  original: 'with_name' | 'without_name' | 'no';
  contactPublic: boolean;
}

export interface CreateReportOptions {
  now?: Date;
  /** Inicio del borrador (si no se pasa, se lee de la conversación). */
  draftStartedAt?: Date | null;
  /** Solo cuentan los mensajes creados hasta este instante (inclusive). */
  until?: Date;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const NOT_WORD_BEFORE = String.raw`(?<![\p{L}\p{N}])`;
const NOT_WORD_AFTER = String.raw`(?![\p{L}\p{N}])`;

function wordRegex(word: string, flags: string): RegExp {
  return new RegExp(`${NOT_WORD_BEFORE}${escapeRegExp(word)}${NOT_WORD_AFTER}`, flags);
}

/**
 * Saca el nombre del autor sin tocar palabras que lo contienen ("mañana" con "Ana"). Primero el nombre
 * completo (sin distinguir mayúsculas) y después cada parte de 3 o más letras, pero solo escrita con
 * inicial mayúscula: así "Luz" (el nombre) se va y "luz" (la palabra) se queda. Limpia espacios y puntuación sueltos.
 */
export function stripName(text: string, name: string | undefined): string {
  const n = name?.trim().replace(/\s+/g, ' ');
  if (!n) return text;
  // Un nombre de una sola palabra puede ser también una palabra común ("luz"): ahí vale solo la forma con mayúscula.
  let out = n.includes(' ') ? text.replace(wordRegex(n, 'giu'), '') : text;
  for (const token of n.split(' ')) {
    if ([...token].length < 3) continue;
    const capitalized = token.charAt(0).toUpperCase() + token.slice(1).toLowerCase();
    out = out.replace(wordRegex(capitalized, 'gu'), '');
  }
  return out
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+([,.;:!?])/g, '$1')
    .replace(/([,;:])(?:\s*[,;:])+/g, '$1')
    .replace(/^[ \t,;:]+/gm, '')
    .replace(/[ \t]*[,;:]*[ \t]*$/gm, '')
    .trim();
}

/** Instante en que empezó el día local de `now` en `env.TZ_DISPLAY`. */
export function startOfLocalDay(now: Date, timeZone: string = env.TZ_DISPLAY): Date {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const elapsedMs = ((get('hour') * 60 + get('minute')) * 60 + get('second')) * 1000 + now.getMilliseconds();
  return new Date(now.getTime() - elapsedMs);
}

export async function countReportsToday(contactId: string, now: Date): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(reports)
    .where(and(eq(reports.contactId, contactId), gte(reports.createdAt, startOfLocalDay(now))));
  return row?.n ?? 0;
}

type DraftMessage = typeof messages.$inferSelect;

async function loadDraftMessages(
  convId: string,
  draftStartedAt: Date | null,
  until?: Date,
  executor: Pick<typeof db, 'select'> = db,
): Promise<DraftMessage[]> {
  return executor
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, convId),
        eq(messages.direction, 'in'),
        ne(messages.kind, 'button'),
        draftStartedAt ? gte(messages.createdAt, draftStartedAt) : undefined,
        until ? lte(messages.createdAt, until) : undefined,
      ),
    )
    .orderBy(asc(messages.createdAt), asc(messages.id));
}

function originalLine(m: DraftMessage): string | null {
  if (m.kind === 'audio') return m.transcript ? `Transcripción del audio: ${m.transcript}` : null;
  if (m.kind === 'text' || m.kind === 'image' || m.kind === 'video') return m.text || null;
  return null;
}

/** Mensajes del borrador en orden: textos, audios como transcripción, epígrafes de fotos y videos. */
export function joinOriginal(msgs: DraftMessage[]): string {
  return msgs.map(originalLine).filter((l): l is string => !!l).join('\n');
}

/** Texto original del borrador en curso (para la ficha de confirmación). */
export async function draftOriginalText(
  convId: string,
  draftStartedAt: Date | null,
  until?: Date,
): Promise<string> {
  return joinOriginal(await loadDraftMessages(convId, draftStartedAt, until));
}

function parseDate(iso: string | undefined): Date | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

function firstPlate(draft: ConvDraft): string | null {
  const x = draft.extraction;
  for (const raw of [x.vehicle?.plate, ...x.platesInImages]) {
    const p = raw ? normalizePlate(raw) : null;
    if (p) return p;
  }
  return null;
}

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export interface PendingJob {
  queue: QueueName;
  data: object;
}

/**
 * Inserta el reporte (y su media) dentro de la transacción del llamador. Devuelve los trabajos
 * (cruce de patentes, push urgente) que hay que encolar DESPUÉS del commit.
 */
export async function insertReportFromDraft(
  tx: Tx,
  convId: string,
  draft: ConvDraft,
  consent: ReportConsent,
  opts: CreateReportOptions = {},
): Promise<{ report: Report; jobs: PendingJob[] }> {
  const now = opts.now ?? new Date();
  const x = draft.extraction;
  if (!x.category) throw new Error('El borrador no tiene categoría');
  const category: Category = x.category;

  {
    const [conv] = await tx.select().from(conversations).where(eq(conversations.id, convId));
    if (!conv) throw new Error(`Conversación ${convId} inexistente`);
    const draftStartedAt = opts.draftStartedAt !== undefined ? opts.draftStartedAt : conv.draftStartedAt;
    const draftMessages = await loadDraftMessages(convId, draftStartedAt, opts.until, tx);

    const author = x.authorNameInText;
    const originalRaw = joinOriginal(draftMessages);
    const originalText = consent.original === 'without_name' ? stripName(originalRaw, author) : originalRaw;
    const occurredAt = parseDate(x.occurredAt);
    const plateNormalized = firstPlate(draft);
    const emergency = x.emergencyNow;
    const urgent = isUrgent(
      { category, subtype: x.subtype, emergency, occurredAt, hasPlateMatch: false },
      now,
    );

    const [row] = await tx
      .insert(reports)
      .values({
        contactId: conv.contactId,
        category,
        subtype: x.subtype ?? null,
        status: x.sensitive ? 'held' : 'visible',
        occurredAt,
        lat: draft.geocode?.lat ?? null,
        lng: draft.geocode?.lng ?? null,
        addressText: draft.geocode?.label ?? x.locationText ?? null,
        locationConfidence: draft.geocode?.confidence ?? null,
        // El resumen es público en el mapa instantáneo: nunca lleva el nombre del autor ni datos de contacto (R28).
        summary: scrubPublicText(stripName(x.summary, author)),
        neutralDescription: scrubPublicText(stripName(x.neutralDescription, author)),
        originalText,
        originalConsent: consent.original,
        // Un botón de contacto viejo no vale para categorías que no lo preguntan.
        contactPublicConsent: asksContactConsent(category) ? consent.contactPublic : false,
        vehicle: x.vehicle ?? null,
        plateNormalized,
        sensitive: x.sensitive,
        sensitiveReasons: x.sensitiveReasons,
        emergency,
        urgent,
      })
      .returning();

    const media = draftMessages.filter(
      (m): m is DraftMessage & { mediaKey: string; kind: MediaKind } =>
        !!m.mediaKey && (m.kind === 'image' || m.kind === 'video' || m.kind === 'audio'),
    );
    if (media.length) {
      await tx.insert(reportMedia).values(
        media.map((m) => ({
          reportId: row.id,
          kind: m.kind,
          originalKey: m.mediaKey,
          foreignWatermark: m.kind !== 'audio' && x.foreignWatermark,
        })),
      );
    }
    await notifyEvent(tx, { type: 'report.created', reportId: row.id });
    const jobs: PendingJob[] = [];
    const crossesPlates = !!row.plateNormalized && matchesPlates(category);
    if (crossesPlates) jobs.push({ queue: QUEUES.plateMatch, data: { reportId: row.id } });
    // R31: un avistamiento, descartado o abandonado con patente recibe su único push desde el cruce (de
    // coincidencia si la hay; si no, el normal). Los robos conservan su push acá.
    const pushFromPlateMatch = crossesPlates && category !== 'robo';
    if (row.urgent && !pushFromPlateMatch) jobs.push({ queue: QUEUES.sendPush, data: { kind: 'urgent', reportId: row.id } });
    // Publicación automática (opcional): robo de moto o auto, urgente, con patente y sin nada sensible sale
    // al Canal sin aprobación, solo con texto. El reporte sigue `visible`.
    if (
      category === 'robo' &&
      (row.subtype === 'moto' || row.subtype === 'auto') &&
      row.urgent &&
      row.plateNormalized &&
      row.sensitiveReasons.length === 0 &&
      row.status !== 'held' &&
      (await getFlag('autoPublishVehicleTheft', tx))
    ) {
      const [pub] = await tx
        .insert(publications)
        .values({ reportId: row.id, target: 'channel', format: 'text', status: 'queued', publishedBy: 'auto' })
        .returning({ id: publications.id });
      await notifyEvent(tx, { type: 'publication.updated', reportId: row.id, publicationId: pub!.id });
      jobs.push({ queue: QUEUES.publishChannel, data: { publicationId: pub!.id } });
    }
    return { report: row, jobs };
  }
}

/** Crea el reporte en su propia transacción y encola los trabajos después del commit. */
export async function createReportFromDraft(
  convId: string,
  draft: ConvDraft,
  consent: ReportConsent,
  opts: CreateReportOptions = {},
): Promise<Report> {
  const { report, jobs } = await db.transaction((tx) => insertReportFromDraft(tx, convId, draft, consent, opts));
  for (const j of jobs) await enqueueJob(j.queue, j.data);
  return report;
}

/** Estados de un robo que la consulta de patente cuenta como vigente: nunca `held` (delicado) ni `resolved` (R27). */
const PLATE_QUERY_STATUSES = ['visible', 'approved'] as const;

/**
 * Robo vigente más reciente con esa patente (normalizada), o null. La zona nunca es una dirección exacta:
 * el barrio, o la calle sin la altura, o "Mar del Plata" (R27).
 */
export async function answerPlateQuery(
  plate: string,
): Promise<{ zone: string; occurredAt: Date | null } | null> {
  const normalized = normalizePlate(plate);
  if (!normalized) return null;
  const [r] = await db
    .select({ addressText: reports.addressText, occurredAt: reports.occurredAt })
    .from(reports)
    .where(
      and(
        eq(reports.category, 'robo'),
        inArray(reports.status, [...PLATE_QUERY_STATUSES]),
        eq(reports.plateNormalized, normalized),
      ),
    )
    .orderBy(desc(reports.createdAt))
    .limit(1);
  return r ? { zone: publicZone(r.addressText), occurredAt: r.occurredAt } : null;
}

/**
 * Marca como resuelto el último reporte activo del contacto. Devuelve false si no hay ninguno.
 * Un `held` (delicado) no pasa a `resolved`, que es público: queda `held` con `resolvedAt`, en la cola del
 * admin y fuera del mapa. Si después el admin lo aprueba, pasa a `resolved` (R25).
 */
export async function resolveLatestActiveReport(
  contactId: string,
  now: Date,
  executor: Pick<typeof db, 'select' | 'update'> = db,
): Promise<boolean> {
  const [latest] = await executor
    .select({ id: reports.id, status: reports.status })
    .from(reports)
    .where(
      and(eq(reports.contactId, contactId), inArray(reports.status, [...ACTIVE_STATUSES]), isNull(reports.resolvedAt)),
    )
    .orderBy(desc(reports.createdAt))
    .limit(1);
  if (!latest) return false;
  await executor
    .update(reports)
    .set(latest.status === 'held' ? { resolvedAt: now } : { status: 'resolved', resolvedAt: now })
    .where(eq(reports.id, latest.id));
  return true;
}

