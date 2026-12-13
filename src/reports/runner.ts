import { and, asc, desc, eq, gte, inArray, isNull, lt, type SQL } from 'drizzle-orm';
import { copy } from '@/src/bot/copy';
import {
  WhatsAppApiError,
  createWhatsAppClient,
  type WaButton,
  type WhatsAppClient,
} from '@/src/channels/whatsapp/client';
import { buttonIdOf, mediaIdOf } from '@/src/channels/whatsapp/parse';
import { env } from '@/src/config/env';
import { db } from '@/src/db/client';
import {
  contacts,
  conversations,
  messages,
  reports,
  type Contact,
  type Conversation,
  type Message,
  type Report,
} from '@/src/db/schema';
import {
  BUTTON_IDS,
  IDLE,
  step,
  type BotAction,
  type ButtonId,
  type ConvDraft,
  type ConvEvent,
  type ConvSnapshot,
  type MenuChoice,
} from '@/src/domain/conversation';
import { normalizePlate } from '@/src/domain/plates';
import { describeError, isNetworkError } from '@/src/errors';
import { geocode as defaultGeocode, type GeocodeResult } from '@/src/geocode/geocode';
import { QUEUES } from '@/src/jobs/boss';
import { enqueueAfterCommit } from '@/src/jobs/enqueue';
import { LlmUnavailableError, extract as defaultExtract, type ExtractInput } from '@/src/llm/extract';
import type { Extraction } from '@/src/llm/schema';
import { newMediaKey, type MediaStorage } from '@/src/media/storage';
import { getMediaStorage } from '@/src/media/storage-instance';
import {
  answerPlateQuery,
  countReportsToday,
  draftOriginalText,
  insertReportFromDraft,
  resolveLatestActiveReport,
  type PendingJob,
  type Tx,
} from '@/src/reports/repo';

export interface RunnerDeps {
  wa?: WhatsAppClient;
  extract?: (input: ExtractInput) => Promise<Extraction>;
  geocode?: (text: string) => Promise<GeocodeResult | null>;
  storage?: MediaStorage;
  now?: () => Date;
  /** Último intento del trabajo en pg-boss: un error inesperado ya no se reintenta (ver runConversation). */
  lastAttempt?: boolean;
}

const HANDOFF_PAUSE_MS = 24 * 60 * 60 * 1000;
/** Ventana después de confirmar un reporte en la que un "gracias" recibe una sola línea de cierre (R29). */
const CLOSING_WINDOW_MS = 30 * 60 * 1000;
/** "1", "2" o "3", con espacios y opcionalmente un punto o paréntesis al final (R30). */
const MENU_REPLY = /^\s*([123])\s*[.)]?\s*$/;
const MENU_CHOICES: Record<string, MenuChoice> = { '1': 'report', '2': 'plate_query', '3': 'admin' };
const MEDIA_KINDS = new Set(['audio', 'image', 'video']);

/** Mensajes que se atienden juntos: un botón solo, o una tanda de otros mensajes seguidos. */
type Item = { msgs: Message[]; button?: ButtonId };

interface Ctx extends Required<Omit<RunnerDeps, 'lastAttempt'>> {
  convId: string;
  contact: Contact;
  snapshot: ConvSnapshot;
  draftStartedAt: Date | null;
  pausedUntil: Date | null;
}

/** El estado guardado, como lo espera el dominio: con borrador solo si hay un reporte en curso. */
function snapshotOf({ state, draft, correctionCount, failedAttempts }: Conversation): ConvSnapshot {
  const counters = { correctionCount, failedAttempts };
  switch (state) {
    case 'awaiting_info':
    case 'awaiting_confirmation':
    case 'awaiting_consent':
      return draft ? { ...counters, state, draft } : { ...counters, state: 'idle' };
    case 'paused': // ya no se escribe
      return { ...counters, state: 'handoff' };
    default:
      return { ...counters, state };
  }
}

/** Los botones desconocidos no forman un evento. */
function buildItems(pending: Message[]): Item[] {
  const items: Item[] = [];
  for (const m of pending) {
    const last = items.at(-1);
    if (m.kind === 'button') {
      const id = buttonIdOf(m.raw);
      const button = BUTTON_IDS.find((b) => b === id);
      if (button) items.push({ msgs: [m], button });
    } else if (last && !last.button) last.msgs.push(m);
    else items.push({ msgs: [m] });
  }
  return items;
}

function formatWhen(d: Date): string {
  return new Intl.DateTimeFormat('es-AR', {
    timeZone: env.TZ_DISPLAY,
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(d);
}

function parseDate(iso: string | undefined): Date | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

interface Reply {
  text: string;
  buttons?: WaButton[];
}

async function send(ctx: Ctx, { text, buttons }: Reply): Promise<void> {
  const to = ctx.contact.phone ?? ctx.contact.externalId;
  try {
    const wamid = buttons ? await ctx.wa.sendButtons(to, text, buttons) : await ctx.wa.sendText(to, text);
    await db.insert(messages).values({
      conversationId: ctx.convId,
      direction: 'out',
      externalId: wamid || null,
      kind: buttons ? 'button' : 'text',
      text,
      processedAt: ctx.now(),
    });
  } catch (err) {
    // Los envíos van DESPUÉS del commit de los efectos: un fallo acá nunca reintenta el trabajo
    // (los efectos ya están guardados). El vecino puede volver a escribir.
    console.error(`[runner] no se pudo enviar el mensaje (conversationId=${ctx.convId})`, describeError(err));
  }
}

/** Errores que conviene reintentar: Gemini caído (no fatal), red (incluye timeouts), 429 y 5xx de Meta. El resto es determinístico. */
export function isTransient(err: unknown): boolean {
  if (err instanceof LlmUnavailableError) return !err.fatal;
  if (err instanceof WhatsAppApiError) return err.status === 429 || err.status >= 500;
  return isNetworkError(err);
}

async function downloadMedia(ctx: Ctx, m: Message): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
  if (m.mediaKey) {
    const stored = await ctx.storage.get(m.mediaKey);
    if (stored) return { bytes: stored.bytes, mimeType: stored.mime };
  }
  const mediaId = mediaIdOf(m.raw, m.kind);
  if (!mediaId) return null;
  try {
    const { bytes, mimeType } = await ctx.wa.downloadMedia(mediaId);
    const key = newMediaKey(mimeType);
    await ctx.storage.put(key, bytes, mimeType);
    await db.update(messages).set({ mediaKey: key }).where(eq(messages.id, m.id));
    return { bytes, mimeType };
  } catch (err) {
    if (isTransient(err)) throw err;
    // Error permanente (404, mime no soportado...): reintentar no lo arregla. Se sigue sin el archivo.
    console.error(
      `[runner] no se pudo descargar la media (conversationId=${ctx.convId}, messageId=${m.id})`,
      describeError(err),
    );
    return null;
  }
}

/** Texto del último mensaje que mandó el bot en la conversación. */
async function lastOutboundText(convId: string): Promise<string | null> {
  const [m] = await db
    .select({ text: messages.text })
    .from(messages)
    .where(and(eq(messages.conversationId, convId), eq(messages.direction, 'out')))
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(1);
  return m?.text ?? null;
}

/**
 * Eventos que se resuelven sin la IA (R30): un "1/2/3" justo después del menú, o una patente válida cuando el
 * bot la pidió. Solo para un único mensaje de texto.
 */
async function deterministicEvent(ctx: Ctx, group: Message[]): Promise<ConvEvent | null> {
  const [m] = group;
  if (group.length !== 1 || m?.kind !== 'text' || !m.text) return null;
  if (ctx.snapshot.state === 'awaiting_plate') {
    const plate = normalizePlate(m.text);
    if (plate) return { type: 'plate_reply', plate };
  }
  const choice = MENU_REPLY.exec(m.text)?.[1];
  if (choice && (await lastOutboundText(ctx.convId)) === copy.menu()) {
    return { type: 'menu_choice', choice: MENU_CHOICES[choice]! };
  }
  return null;
}

/** Si el bot confirmó un reporte de este contacto hace menos de 30 min: `fresh` o `closed` según ya haya cerrado. */
async function afterReportWindow(ctx: Ctx): Promise<'fresh' | 'closed' | undefined> {
  const since = new Date(ctx.now().getTime() - CLOSING_WINDOW_MS);
  const [r] = await db
    .select({ createdAt: reports.createdAt })
    .from(reports)
    .where(and(eq(reports.contactId, ctx.contact.id), gte(reports.createdAt, since)))
    .orderBy(desc(reports.createdAt))
    .limit(1);
  if (!r) return undefined;
  const [closing] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, ctx.convId),
        eq(messages.direction, 'out'),
        eq(messages.text, copy.closing()),
        gte(messages.createdAt, r.createdAt),
      ),
    )
    .limit(1);
  return closing ? 'closed' : 'fresh';
}

async function extractionEvent(ctx: Ctx, group: Message[]): Promise<Extract<ConvEvent, { type: 'extraction' }>> {
  const input: ExtractInput['messages'] = [];
  for (const m of group) {
    const media = MEDIA_KINDS.has(m.kind) ? await downloadMedia(ctx, m) : null;
    const loc = m.kind === 'location' ? m.location : null;
    input.push({
      id: m.id,
      kind: m.kind,
      text: loc ? `Ubicación compartida: ${loc.name ?? loc.address ?? `${loc.lat}, ${loc.lng}`}` : (m.text ?? undefined),
      mediaBytes: media?.bytes,
      mimeType: media?.mimeType,
    });
  }
  const extraction = await ctx.extract({
    messages: input,
    previousDraft: ctx.snapshot.draft?.extraction,
    now: ctx.now(),
  });

  // Si falla algo antes de este punto no se guarda nada: el trabajo se reintenta entero.
  for (const t of extraction.transcripts) {
    if (group.some((m) => m.id === t.messageId)) {
      await db.update(messages).set({ transcript: t.text }).where(eq(messages.id, t.messageId));
    }
  }

  return {
    type: 'extraction',
    extraction,
    geocode: await locate(ctx, group, extraction.locationText),
    reportsToday: await countReportsToday(ctx.contact.id, ctx.now()),
    afterReport:
      extraction.intent === 'smalltalk' && ctx.snapshot.state === 'idle' ? await afterReportWindow(ctx) : undefined,
  };
}

/** La ubicación compartida; si no, el lugar que dijo el vecino, que se geocodifica solo si cambió. */
async function locate(ctx: Ctx, group: Message[], locationText: string | undefined): Promise<GeocodeResult | null> {
  const pin = group.findLast((m) => m.kind === 'location' && m.location)?.location;
  if (pin) {
    const label = pin.name ?? pin.address ?? 'Ubicación compartida';
    return { lat: pin.lat, lng: pin.lng, label, confidence: 1, source: 'cache' };
  }
  const { extraction, geocode: known } = ctx.snapshot.draft ?? {};
  if (locationText && !(known && extraction?.locationText === locationText)) return ctx.geocode(locationText);
  return known ?? null;
}

/** La ficha para confirmar. Sin categoría no hay qué mostrar: se pregunta qué pasó. */
function cardReply({ extraction: x, geocode }: ConvDraft, offerAdmin: boolean, originalText: string): Reply {
  if (!x.category) return { text: copy.askMissing(['what']) };
  const v = x.vehicle;
  const occurredAt = parseDate(x.occurredAt);
  const card = copy.confirmationCard({
    category: x.category,
    subtype: x.subtype,
    summary: x.summary,
    when: occurredAt ? formatWhen(occurredAt) : undefined,
    address: geocode?.label ?? x.locationText,
    vehicle: [v?.type, v?.brand, v?.model, v?.color].filter(Boolean).join(' '),
    plate: v?.plate ?? x.platesInImages[0],
    originalText,
  });
  return {
    text: offerAdmin ? `${card}\n\n${copy.offerAdminLine()}` : card,
    buttons: [
      { id: 'confirm', title: 'Confirmar' },
      { id: 'correct', title: 'Corregir' },
      { id: 'admin', title: 'Hablar con un admin' },
    ],
  };
}

/** Los mensajes que forman el borrador: desde que empezó y, si el evento es un botón, hasta ese botón. */
interface DraftRange {
  /** null: borrador viejo que no guardó cuándo empezó, valen todos los mensajes. */
  draftStartedAt: Date | null;
  until?: Date;
}

/** Lo que dejaron en la base las acciones de un evento, y los trabajos a encolar después del commit. */
interface Effects {
  /** Falta si el borrador no tenía categoría: no se puede publicar y se descarta. */
  report?: Report;
  resolved?: boolean;
  jobs: PendingJob[];
}

/**
 * Efectos en la base de un evento (crear el reporte, resolver, pausar por handoff). Corren DENTRO de la
 * transacción del evento, junto con el estado de la conversación y el cursor `processedAt`: o se guarda
 * todo o nada, así un reintento nunca duplica un reporte ni resuelve el siguiente.
 */
async function applyEffects(ctx: Ctx, tx: Tx, actions: BotAction[], range: DraftRange): Promise<Effects> {
  const effects: Effects = { jobs: [] };
  for (const a of actions) {
    if (a.type === 'create_report' && a.draft.extraction.category) {
      const created = await insertReportFromDraft(tx, ctx.convId, a.draft, a.consent, { now: ctx.now(), ...range });
      effects.report = created.report;
      effects.jobs.push(...created.jobs);
    } else if (a.type === 'mark_resolved') {
      effects.resolved = await resolveLatestActiveReport(ctx.contact.id, ctx.now(), tx);
    } else if (a.type === 'handoff') {
      ctx.pausedUntil = new Date(ctx.now().getTime() + HANDOFF_PAUSE_MS);
      effects.jobs.push({ queue: QUEUES.sendPush, data: { kind: 'handoff', conversationId: ctx.convId } });
    }
  }
  return effects;
}

/** Acciones que siempre contestan lo mismo. */
const STATIC_REPLIES = {
  send_emergency: { text: copy.emergency911() },
  ask_correction: { text: copy.askCorrection() },
  ask_contact: {
    text: copy.contactQuestion(),
    buttons: [
      { id: 'contact_yes', title: 'Mostrar mi WhatsApp' },
      { id: 'contact_no', title: 'No mostrar WhatsApp' },
    ],
  },
  send_menu: { text: copy.menu() },
  send_closing: { text: copy.closing() },
  ask_report: { text: copy.askReport() },
  ask_plate: { text: copy.askPlate() },
  send_daily_limit: { text: copy.dailyLimit() },
  send_did_not_understand: { text: copy.didNotUnderstand() },
  handoff: { text: copy.handoffAck() },
} satisfies Partial<Record<BotAction['type'], Reply>>;

/** El mensaje que le llega al vecino por una acción. */
async function replyTo(ctx: Ctx, a: BotAction, range: DraftRange, effects: Effects): Promise<Reply> {
  switch (a.type) {
    case 'ask_missing':
      return { text: copy.askMissing(a.fields) };
    case 'send_card':
      return cardReply(a.draft, a.offerAdmin, await draftOriginalText(ctx.convId, range.draftStartedAt, range.until));
    case 'ask_consent':
      return copy.consentQuestion(a.hasName);
    case 'create_report': {
      const { report } = effects;
      if (!report) return STATIC_REPLIES.send_did_not_understand;
      const { category, subtype } = report;
      return {
        text: copy.published(`${env.PUBLIC_BASE_URL}/r/${report.id}`, { category, subtype: subtype ?? undefined }),
      };
    }
    case 'mark_resolved':
      return effects.resolved ? { text: copy.resolvedAck() } : STATIC_REPLIES.send_did_not_understand;
    case 'answer_plate_query': {
      const match = await answerPlateQuery(a.plate);
      const when = match?.occurredAt ? formatWhen(match.occurredAt) : 'sin fecha';
      return { text: copy.plateQueryResult(match && { zone: match.zone, when }) };
    }
    default:
      return STATIC_REPLIES[a.type];
  }
}

type Executor = Pick<typeof db, 'update'>;

async function saveState(ctx: Ctx, executor: Executor = db): Promise<void> {
  await executor
    .update(conversations)
    .set({
      ...ctx.snapshot,
      draft: ctx.snapshot.draft ?? null,
      botPausedUntil: ctx.pausedUntil,
      draftStartedAt: ctx.draftStartedAt,
    })
    .where(eq(conversations.id, ctx.convId));
}

async function markProcessed(now: Date, where: SQL | undefined, executor: Executor = db): Promise<void> {
  await executor.update(messages).set({ processedAt: now }).where(where);
}

const withIds = (msgs: Message[]) => inArray(messages.id, msgs.map((m) => m.id));

async function processItem(ctx: Ctx, { msgs, button }: Item): Promise<void> {
  const event: ConvEvent = button
    ? { type: 'button', id: button }
    : ((await deterministicEvent(ctx, msgs)) ?? (await extractionEvent(ctx, msgs)));
  const { next, actions } = step(ctx.snapshot, event);

  const firstAt = msgs[0]!.createdAt;
  const range: DraftRange = {
    draftStartedAt: ctx.draftStartedAt ?? (button ? null : firstAt),
    until: button ? firstAt : undefined,
  };
  ctx.snapshot = next;
  ctx.draftStartedAt = next.draft ? range.draftStartedAt : null;

  // Una sola transacción por evento: efectos + estado + cursor.
  const effects = await db.transaction(async (tx) => {
    const applied = await applyEffects(ctx, tx, actions, range);
    await saveState(ctx, tx);
    await markProcessed(ctx.now(), withIds(msgs), tx);
    return applied;
  });

  // Después del commit: trabajos y envíos. Un fallo en cualquiera se loguea sin reintentar el evento.
  await enqueueAfterCommit(effects.jobs);
  for (const a of actions) await send(ctx, await replyTo(ctx, a, range, effects));
}

/**
 * Handler de `process-conversation`: procesa los mensajes entrantes nuevos de una conversación.
 * Idempotente: sin mensajes sin procesar no hace nada (Meta reintenta y el webhook re-encola).
 */
export async function runConversation(conversationId: string, deps: RunnerDeps = {}): Promise<void> {
  const [row] = await db
    .select({ conv: conversations, contact: contacts })
    .from(conversations)
    .innerJoin(contacts, eq(contacts.id, conversations.contactId))
    .where(eq(conversations.id, conversationId));
  if (!row) return;
  const { conv, contact } = row;

  const snapshot = snapshotOf(conv);
  const ctx: Ctx = {
    convId: conv.id,
    contact,
    snapshot,
    // Sin borrador, una fecha que haya quedado guardada es de un reporte anterior.
    draftStartedAt: snapshot.draft ? conv.draftStartedAt : null,
    pausedUntil: conv.botPausedUntil,
    wa: deps.wa ?? createWhatsAppClient(),
    storage: deps.storage ?? getMediaStorage(),
    extract: deps.extract ?? defaultExtract,
    geocode: deps.geocode ?? defaultGeocode,
    now: deps.now ?? (() => new Date()),
  };
  const unprocessed = and(
    eq(messages.conversationId, conv.id),
    eq(messages.direction, 'in'),
    isNull(messages.processedAt),
  );

  if (contact.blocked) return markProcessed(ctx.now(), unprocessed);
  if (ctx.pausedUntil && ctx.pausedUntil > ctx.now()) return;
  if (ctx.snapshot.state === 'handoff') {
    // Pausa sin fecha de fin (la maneja un admin): los mensajes son para el humano, no pasan por la IA.
    if (!ctx.pausedUntil) return markProcessed(ctx.now(), unprocessed);
    // Terminó la pausa: vuelve a idle. Lo que el vecino escribió durante la pausa era para el admin.
    await markProcessed(ctx.now(), and(unprocessed, lt(messages.createdAt, ctx.pausedUntil)));
    ctx.snapshot = IDLE;
    ctx.pausedUntil = null;
    await saveState(ctx);
  }

  const pending = await db.select().from(messages).where(unprocessed).orderBy(asc(messages.createdAt), asc(messages.id));
  if (pending.length === 0) return;
  // Solo los que se cargaron al inicio: los que llegaron durante la corrida esperan al próximo trabajo.
  const discardPending = () => markProcessed(ctx.now(), and(unprocessed, withIds(pending)));

  // Cada evento se guarda al terminar: si la IA cae (LlmUnavailableError) en uno, los anteriores
  // quedan hechos y los pendientes se reintentan con el trabajo.
  try {
    for (const item of buildItems(pending)) {
      await processItem(ctx, item);
      if (ctx.snapshot.state === 'handoff') break;
    }
  } catch (err) {
    // Un error fatal de la IA (B-5) no se arregla reintentando: se descarta enseguida. Cualquier otro error
    // (transitorio o inesperado) se reintenta, salvo en el último intento. Al descartar, los mensajes quedan
    // procesados (la conversación nunca queda bloqueada) y el vecino recibe una línea para volver a probar.
    const fatal = err instanceof LlmUnavailableError && err.fatal;
    if (!fatal && !deps.lastAttempt) throw err;
    // Log sin el mensaje crudo del error: puede traer el texto del vecino o el cuerpo de la respuesta.
    console.error(
      `[runner] ${fatal ? 'error fatal' : 'error en el último intento'} (conversationId=${conv.id}): se descartan los mensajes pendientes`,
      describeError(err),
      err instanceof Error && err.cause ? `causa: ${describeError(err.cause)}` : '',
    );
    await discardPending();
    await send(ctx, { text: copy.processingFailed() });
    return;
  }
  // Sin evento propio: los botones desconocidos y, si pasó a un admin en esta tanda, los mensajes que siguen.
  await discardPending();
}
