import { and, asc, desc, eq, gte, inArray, isNull, lt } from 'drizzle-orm';
import { copy, type ConfirmationDraft } from '@/src/bot/copy';
import { WhatsAppApiError, createWhatsAppClient, type WhatsAppClient } from '@/src/channels/whatsapp/client';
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
} from '@/src/db/schema';
import {
  step,
  type BotAction,
  type ButtonId,
  type ConvDraft,
  type ConvEvent,
  type ConvSnapshot,
  type MenuChoice,
} from '@/src/domain/conversation';
import { normalizePlate } from '@/src/domain/plates';
import { geocode as defaultGeocode, type GeocodeResult } from '@/src/geocode/geocode';
import { QUEUES, enqueueJob } from '@/src/jobs/boss';
import { LlmUnavailableError, extract as defaultExtract, type ExtractInput } from '@/src/llm/extract';
import type { Extraction } from '@/src/llm/schema';
import type { Category } from '@/src/domain/categories';
import { newMediaKey, type MediaStorage } from '@/src/media/storage';
import { getMediaStorage } from '@/src/media/storage-instance';
import { describeError } from '@/src/publish/channel/safe-error';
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
const BUTTON_IDS: ReadonlySet<string> = new Set<ButtonId>([
  'confirm',
  'correct',
  'admin',
  'consent_with_name',
  'consent_without_name',
  'consent_yes',
  'consent_no',
  'contact_yes',
  'contact_no',
]);
const MEDIA_KINDS = new Set(['audio', 'image', 'video']);

type Item = { type: 'button'; id: ButtonId; msg: Message } | { type: 'group'; msgs: Message[] };

interface Ctx {
  conv: Conversation;
  contact: Contact;
  to: string;
  snapshot: ConvSnapshot;
  draftStartedAt: Date | null;
  pausedUntil: Date | null;
  wa: () => WhatsAppClient;
  storage: () => MediaStorage;
  extract: (input: ExtractInput) => Promise<Extraction>;
  geocode: (text: string) => Promise<GeocodeResult | null>;
  now: () => Date;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Id del botón o fila de lista que tocó el vecino, tal como llegó de Meta. */
function buttonIdOf(m: Message): string | undefined {
  if (!isObj(m.raw)) return undefined;
  const interactive = isObj(m.raw.interactive) ? m.raw.interactive : {};
  const reply = isObj(interactive.button_reply)
    ? interactive.button_reply
    : isObj(interactive.list_reply)
      ? interactive.list_reply
      : undefined;
  const id = reply?.id ?? (isObj(m.raw.button) ? m.raw.button.payload : undefined);
  return typeof id === 'string' ? id : undefined;
}

function mediaIdOf(m: Message): string | undefined {
  if (!isObj(m.raw) || !isObj(m.raw[m.kind])) return undefined;
  const id = (m.raw[m.kind] as Obj).id;
  return typeof id === 'string' ? id : undefined;
}

/** Agrupa mensajes consecutivos que no son botones en un solo evento de extracción. */
function buildItems(pending: Message[]): Item[] {
  const items: Item[] = [];
  for (const m of pending) {
    if (m.kind === 'button') {
      const id = buttonIdOf(m);
      if (id && BUTTON_IDS.has(id)) items.push({ type: 'button', id: id as ButtonId, msg: m });
      continue;
    }
    const last = items[items.length - 1];
    if (last?.type === 'group') last.msgs.push(m);
    else items.push({ type: 'group', msgs: [m] });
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

async function send(ctx: Ctx, text: string, buttons?: { id: ButtonId; title: string }[]): Promise<void> {
  try {
    const wamid = buttons
      ? await ctx.wa().sendButtons(ctx.to, text, buttons)
      : await ctx.wa().sendText(ctx.to, text);
    await db.insert(messages).values({
      conversationId: ctx.conv.id,
      direction: 'out',
      externalId: wamid || null,
      kind: buttons ? 'button' : 'text',
      text,
      processedAt: ctx.now(),
    });
  } catch (err) {
    // Los envíos van DESPUÉS del commit de los efectos: un fallo acá nunca reintenta el trabajo
    // (los efectos ya están guardados). El vecino puede volver a escribir.
    console.error(
      `[runner] no se pudo enviar el mensaje (conversationId=${ctx.conv.id})`,
      err instanceof Error ? err.message : err,
    );
  }
}

/** Errores que conviene reintentar: Gemini caído (no fatal), red, 429 y 5xx de Meta. El resto es determinístico. */
export function isTransient(err: unknown): boolean {
  if (err instanceof LlmUnavailableError) return !err.fatal;
  if (err instanceof WhatsAppApiError) return err.status === 429 || err.status >= 500;
  return isNetworkError(err);
}

const NETWORK_CODES = /^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|UND_ERR_.*)$/;

/** Falla de red de fetch (undici): `TypeError: fetch failed` o una causa con código de red. Un TypeError cualquiera es un bug. */
function isNetworkError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err instanceof TypeError && err.message === 'fetch failed') return true;
  const code = (err.cause as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' && NETWORK_CODES.test(code);
}

async function downloadMedia(ctx: Ctx, m: Message): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
  if (m.mediaKey) {
    const stored = await ctx.storage().get(m.mediaKey);
    if (stored) return { bytes: stored.bytes, mimeType: stored.mime };
  }
  const mediaId = mediaIdOf(m);
  if (!mediaId) return null;
  try {
    const { bytes, mimeType } = await ctx.wa().downloadMedia(mediaId);
    const key = newMediaKey(mimeType);
    await ctx.storage().put(key, bytes, mimeType);
    await db.update(messages).set({ mediaKey: key }).where(eq(messages.id, m.id));
    m.mediaKey = key;
    return { bytes, mimeType };
  } catch (err) {
    if (isTransient(err)) throw err;
    // Error permanente (404, mime no soportado...): reintentar no lo arregla. Se sigue sin el archivo.
    console.error(
      `[runner] no se pudo descargar la media (conversationId=${ctx.conv.id}, messageId=${m.id})`,
      err instanceof Error ? err.message : err,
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
  if (choice && (await lastOutboundText(ctx.conv.id)) === copy.menu()) {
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
        eq(messages.conversationId, ctx.conv.id),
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
  const previous = ctx.snapshot.draft;
  const extraction = await ctx.extract({ messages: input, previousDraft: previous?.extraction, now: ctx.now() });

  // Si falla algo antes de este punto no se guarda nada: el trabajo se reintenta entero.
  for (const t of extraction.transcripts) {
    if (group.some((m) => m.id === t.messageId)) {
      await db.update(messages).set({ transcript: t.text }).where(eq(messages.id, t.messageId));
      const m = group.find((g) => g.id === t.messageId);
      if (m) m.transcript = t.text;
    }
  }

  const pin = [...group].reverse().find((m) => m.kind === 'location' && m.location)?.location;
  let geo: GeocodeResult | null;
  if (pin) {
    // Ubicación compartida: pin exacto, no se geocodifica.
    geo = {
      lat: pin.lat,
      lng: pin.lng,
      label: pin.name ?? pin.address ?? 'Ubicación compartida',
      confidence: 1,
      source: 'cache',
    };
  } else if (extraction.locationText) {
    geo =
      previous?.geocode && previous.extraction.locationText === extraction.locationText
        ? previous.geocode
        : await ctx.geocode(extraction.locationText);
  } else {
    geo = previous?.geocode ?? null;
  }

  const afterReport =
    extraction.intent === 'smalltalk' && ctx.snapshot.state === 'idle' ? await afterReportWindow(ctx) : undefined;
  return {
    type: 'extraction',
    extraction,
    geocode: geo,
    reportsToday: await countReportsToday(ctx.contact.id, ctx.now()),
    ...(afterReport ? { afterReport } : {}),
  };
}

function confirmationOf(d: ConvDraft, originalText: string): ConfirmationDraft | null {
  const x = d.extraction;
  if (!x.category) return null;
  const v = x.vehicle;
  const vehicle = [v?.type, v?.brand, v?.model, v?.color].filter(Boolean).join(' ');
  const occurredAt = parseDate(x.occurredAt);
  return {
    category: x.category,
    subtype: x.subtype,
    summary: x.summary,
    when: occurredAt ? formatWhen(occurredAt) : undefined,
    address: d.geocode?.label ?? x.locationText,
    vehicle: vehicle || undefined,
    plate: v?.plate ?? x.platesInImages[0],
    originalText,
  };
}

interface ActionScope {
  /** Inicio del borrador al que se aplican las acciones. */
  draftStartedAt: Date | null;
  /** Último mensaje que cuenta para el borrador (el botón que disparó el evento). */
  until?: Date;
}

type EffectResult =
  | { kind: 'published'; id: string; category: Category; subtype: string | null }
  | { kind: 'invalid_draft' }
  | { kind: 'resolved'; ok: boolean };

/**
 * Efectos en la base de un evento (crear el reporte, resolver, pausar por handoff). Corren DENTRO de la
 * transacción del evento, junto con el estado de la conversación y el cursor `processedAt`: o se guarda
 * todo o nada, así un reintento nunca duplica un reporte ni resuelve el siguiente. Devuelve los trabajos
 * a encolar después del commit.
 */
async function applyEffects(
  ctx: Ctx,
  tx: Tx,
  actions: BotAction[],
  scope: ActionScope,
): Promise<{ results: Map<BotAction, EffectResult>; jobs: PendingJob[] }> {
  const results = new Map<BotAction, EffectResult>();
  const jobs: PendingJob[] = [];
  for (const a of actions) {
    switch (a.type) {
      case 'create_report': {
        const category = a.draft.extraction.category;
        if (!category) {
          // Borrador sin categoría: no se puede publicar. Se descarta y se avisa que no se entendió.
          results.set(a, { kind: 'invalid_draft' });
          ctx.snapshot = { state: 'idle', draft: undefined, correctionCount: 0, failedAttempts: 0 };
          ctx.draftStartedAt = null;
          break;
        }
        const { report, jobs: reportJobs } = await insertReportFromDraft(tx, ctx.conv.id, a.draft, a.consent, {
          now: ctx.now(),
          draftStartedAt: scope.draftStartedAt,
          until: scope.until,
        });
        jobs.push(...reportJobs);
        results.set(a, { kind: 'published', id: report.id, category, subtype: report.subtype });
        break;
      }
      case 'mark_resolved':
        results.set(a, { kind: 'resolved', ok: await resolveLatestActiveReport(ctx.contact.id, ctx.now(), tx) });
        break;
      case 'handoff':
        ctx.pausedUntil = new Date(ctx.now().getTime() + HANDOFF_PAUSE_MS);
        jobs.push({ queue: QUEUES.sendPush, data: { kind: 'handoff', conversationId: ctx.conv.id } });
        break;
    }
  }
  return { results, jobs };
}

async function deliver(
  ctx: Ctx,
  actions: BotAction[],
  scope: ActionScope,
  results: Map<BotAction, EffectResult>,
): Promise<void> {
  let publishedTo: Extract<EffectResult, { kind: 'published' }> | null = null;

  for (const a of actions) {
    switch (a.type) {
      case 'send_emergency':
        await send(ctx, copy.emergency911());
        break;
      case 'ask_missing':
        await send(ctx, copy.askMissing(a.fields));
        break;
      case 'send_card': {
        const original = await draftOriginalText(ctx.conv.id, scope.draftStartedAt, scope.until);
        const card = confirmationOf(a.draft, original);
        if (!card) {
          await send(ctx, copy.askMissing(['what']));
          break;
        }
        const body = copy.confirmationCard(card) + (a.offerAdmin ? `\n\n${copy.offerAdminLine()}` : '');
        await send(ctx, body, [
          { id: 'confirm', title: 'Confirmar' },
          { id: 'correct', title: 'Corregir' },
          { id: 'admin', title: 'Hablar con un admin' },
        ]);
        break;
      }
      case 'ask_correction':
        await send(ctx, copy.askCorrection());
        break;
      case 'ask_consent': {
        const q = copy.consentQuestion({ hasName: a.options.includes('consent_with_name'), asksContact: false });
        const buttons = a.options.flatMap((id) => q.buttons.filter((b) => b.id === id)) as {
          id: ButtonId;
          title: string;
        }[];
        await send(ctx, q.text, buttons);
        if (a.asksContact) {
          await send(ctx, copy.contactQuestion(), [
            { id: 'contact_yes', title: 'Mostrar mi WhatsApp' },
            { id: 'contact_no', title: 'No mostrar WhatsApp' },
          ]);
        }
        break;
      }
      case 'create_report': {
        const r = results.get(a);
        if (r?.kind === 'published') publishedTo = r;
        else await send(ctx, copy.didNotUnderstand());
        break;
      }
      case 'send_published':
        if (publishedTo) {
          await send(
            ctx,
            copy.published(`${env.PUBLIC_BASE_URL}/r/${publishedTo.id}`, {
              category: publishedTo.category,
              subtype: publishedTo.subtype ?? undefined,
            }),
          );
        }
        break;
      case 'send_menu':
        await send(ctx, copy.menu());
        break;
      case 'send_closing':
        await send(ctx, copy.closing());
        break;
      case 'ask_report':
        await send(ctx, copy.askReport());
        break;
      case 'ask_plate':
        await send(ctx, copy.askPlate());
        break;
      case 'send_daily_limit':
        await send(ctx, copy.dailyLimit());
        break;
      case 'send_did_not_understand':
        await send(ctx, copy.didNotUnderstand());
        break;
      case 'answer_plate_query': {
        // El dominio ya manda solo patentes normalizadas; si no, se pide la patente (nunca "no hay reportes" a ciegas).
        if (!normalizePlate(a.plate)) {
          await send(ctx, copy.askPlate());
          break;
        }
        const match = await answerPlateQuery(a.plate);
        await send(
          ctx,
          copy.plateQueryResult(
            match ? { zone: match.zone, when: match.occurredAt ? formatWhen(match.occurredAt) : 'sin fecha' } : null,
          ),
        );
        break;
      }
      case 'handoff':
        await send(ctx, copy.handoffAck());
        break;
      case 'mark_resolved': {
        const r = results.get(a);
        await send(ctx, r?.kind === 'resolved' && r.ok ? copy.resolvedAck() : copy.didNotUnderstand());
        break;
      }
    }
  }
}

/** Guarda el estado de la conversación y marca como procesados los mensajes del evento. */
async function persist(ctx: Ctx, ids: string[], executor: Pick<typeof db, 'update'> = db): Promise<void> {
  const s = ctx.snapshot;
  await executor
    .update(conversations)
    .set({
      state: s.state,
      draft: s.draft ? (s.draft as unknown as Record<string, unknown>) : null,
      correctionCount: s.correctionCount,
      failedAttempts: s.failedAttempts,
      botPausedUntil: ctx.pausedUntil,
      draftStartedAt: ctx.draftStartedAt,
    })
    .where(eq(conversations.id, ctx.conv.id));
  if (ids.length) {
    await executor.update(messages).set({ processedAt: ctx.now() }).where(inArray(messages.id, ids));
  }
}

async function processItem(ctx: Ctx, item: Item): Promise<void> {
  const event: ConvEvent =
    item.type === 'button'
      ? { type: 'button', id: item.id }
      : ((await deterministicEvent(ctx, item.msgs)) ?? (await extractionEvent(ctx, item.msgs)));
  const ids = item.type === 'button' ? [item.msg.id] : item.msgs.map((m) => m.id);

  const result = step(ctx.snapshot, event);
  const startedFor = ctx.draftStartedAt ?? (item.type === 'group' ? item.msgs[0].createdAt : null);
  const scope: ActionScope = {
    draftStartedAt: startedFor,
    until: item.type === 'button' ? item.msg.createdAt : undefined,
  };
  ctx.snapshot = result.next;
  ctx.draftStartedAt = result.next.draft ? startedFor : null;

  // Una sola transacción por evento: efectos + estado + cursor.
  const { results, jobs } = await db.transaction(async (tx) => {
    const applied = await applyEffects(ctx, tx, result.actions, scope);
    await persist(ctx, ids, tx);
    return applied;
  });

  // Después del commit: trabajos (pg-boss queda fuera de la transacción: no se adapta el cliente de
  // drizzle a su opción `db`, así que se encolan acá y un fallo se loguea sin reintentar el evento) y envíos.
  for (const j of jobs) {
    try {
      await enqueueJob(j.queue, j.data);
    } catch (err) {
      console.error(
        `[runner] no se pudo encolar ${j.queue} (conversationId=${ctx.conv.id}, data=${JSON.stringify(j.data)})`,
        err instanceof Error ? err.message : err,
      );
    }
  }
  await deliver(ctx, result.actions, scope, results);
}

/**
 * Handler de `process-conversation`: procesa los mensajes entrantes nuevos de una conversación.
 * Idempotente: sin mensajes sin procesar no hace nada (Meta reintenta y el webhook re-encola).
 */
export async function runConversation(conversationId: string, deps: RunnerDeps = {}): Promise<void> {
  const now = deps.now ?? (() => new Date());
  const [row] = await db
    .select({ conv: conversations, contact: contacts })
    .from(conversations)
    .innerJoin(contacts, eq(contacts.id, conversations.contactId))
    .where(eq(conversations.id, conversationId));
  if (!row) return;
  const { conv, contact } = row;

  const markProcessed = (where: ReturnType<typeof and>) =>
    db.update(messages).set({ processedAt: now() }).where(where);
  const unprocessedIn = and(
    eq(messages.conversationId, conv.id),
    eq(messages.direction, 'in'),
    isNull(messages.processedAt),
  );

  if (contact.blocked) {
    await markProcessed(unprocessedIn);
    return;
  }

  let state = conv.state;
  let draft = conv.draft as ConvDraft | null;
  let correctionCount = conv.correctionCount;
  let failedAttempts = conv.failedAttempts;
  let draftStartedAt = conv.draftStartedAt;
  let pausedUntil = conv.botPausedUntil;

  if (pausedUntil && pausedUntil.getTime() > now().getTime()) return;
  if (pausedUntil && (state === 'handoff' || state === 'paused')) {
    // Terminó la pausa: vuelve a idle. Lo que el vecino escribió durante la pausa era para el admin.
    await markProcessed(and(unprocessedIn, lt(messages.createdAt, pausedUntil)));
    state = 'idle';
    draft = null;
    correctionCount = 0;
    failedAttempts = 0;
    draftStartedAt = null;
    pausedUntil = null;
    await db
      .update(conversations)
      .set({ state, draft: null, correctionCount, failedAttempts, botPausedUntil: null, draftStartedAt: null })
      .where(eq(conversations.id, conv.id));
  }

  const pending = await db.select().from(messages).where(unprocessedIn).orderBy(asc(messages.createdAt), asc(messages.id));
  if (pending.length === 0) return;

  if (state === 'handoff' || state === 'paused') {
    // Pausa sin fecha de fin (la maneja un admin): el bot no responde. Los mensajes se marcan como
    // procesados, pero sin pasar por Gemini ni contestar: son para el humano.
    await markProcessed(unprocessedIn);
    return;
  }

  const ctx: Ctx = {
    conv,
    contact,
    to: contact.phone ?? contact.externalId,
    snapshot: { state, draft: draft ?? undefined, correctionCount, failedAttempts },
    draftStartedAt,
    pausedUntil,
    wa: (() => {
      let c = deps.wa;
      return () => (c ??= createWhatsAppClient());
    })(),
    storage: (() => {
      let s = deps.storage;
      return () => (s ??= getMediaStorage());
    })(),
    extract: deps.extract ?? ((input) => defaultExtract(input)),
    geocode: deps.geocode ?? ((text) => defaultGeocode(text)),
    now,
  };

  // Cada evento se guarda al terminar: si Gemini cae (LlmUnavailableError) en uno, los anteriores
  // quedan hechos y los pendientes se reintentan con el trabajo.
  const items = buildItems(pending);
  try {
    for (const item of items) {
      if (ctx.snapshot.state === 'handoff' || ctx.snapshot.state === 'paused') {
        // Pasó a un admin en esta misma tanda: el resto ya no es para el bot.
        await persist(ctx, item.type === 'button' ? [item.msg.id] : item.msgs.map((m) => m.id));
        continue;
      }
      await processItem(ctx, item);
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
    await markProcessed(and(unprocessedIn, inArray(messages.id, pending.map((m) => m.id))));
    await send(ctx, copy.processingFailed());
    return;
  }

  // Botones desconocidos: sin evento, pero quedan procesados. Solo los que se cargaron al inicio:
  // los que llegaron durante la corrida esperan al próximo trabajo.
  const handled = new Set(items.flatMap((i) => (i.type === 'button' ? [i.msg.id] : i.msgs.map((m) => m.id))));
  const unknown = pending.filter((m) => !handled.has(m.id)).map((m) => m.id);
  if (unknown.length) await markProcessed(inArray(messages.id, unknown));
}
