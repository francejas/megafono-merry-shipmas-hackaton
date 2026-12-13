import type { OriginalConsent } from '@/src/db/schema';
import type { Extraction } from '@/src/llm/schema';
import type { GeocodeResult } from '@/src/geocode/geocode';
import { asksContactConsent } from '@/src/domain/categories';
import { normalizePlate } from '@/src/domain/plates';

export const BUTTON_IDS = [
  'confirm',
  'correct',
  'admin',
  'consent_with_name',
  'consent_without_name',
  'consent_yes',
  'consent_no',
  'contact_yes',
  'contact_no',
] as const;
export type ButtonId = (typeof BUTTON_IDS)[number];

export interface ConvDraft {
  extraction: Extraction;
  geocode: GeocodeResult | null;
  askedMissing: boolean;
  consent?: { original?: OriginalConsent; contactPublic?: boolean };
}

interface Counters {
  correctionCount: number;
  failedAttempts: number;
}
/** Con un reporte en curso siempre hay `draft`; en los demás estados, nunca. */
export type ConvSnapshot = Counters &
  (
    | { state: 'idle' | 'awaiting_plate' | 'handoff'; draft?: undefined }
    | { state: 'awaiting_info' | 'awaiting_confirmation' | 'awaiting_consent'; draft: ConvDraft }
  );

export const IDLE: ConvSnapshot = { state: 'idle', correctionCount: 0, failedAttempts: 0 };

/** Opciones del menú numerado: 1 reportar, 2 consultar una patente, 3 hablar con un admin. */
export type MenuChoice = 'report' | 'plate_query' | 'admin';

export type ConvEvent =
  | {
      type: 'extraction';
      extraction: Extraction;
      geocode: GeocodeResult | null;
      reportsToday: number;
      /**
       * Solo para smalltalk: el bot confirmó un reporte hace menos de 30 min. `fresh` si todavía no mandó la
       * línea de cierre, `closed` si ya la mandó (R29).
       */
      afterReport?: 'fresh' | 'closed';
    }
  | { type: 'button'; id: ButtonId }
  /** Respuesta "1", "2" o "3" al menú, resuelta por el runner sin pasar por la IA (R30). */
  | { type: 'menu_choice'; choice: MenuChoice }
  /** En `awaiting_plate`, un mensaje que es una patente válida (ya normalizada). */
  | { type: 'plate_reply'; plate: string };

export type BotAction =
  | { type: 'send_emergency' }
  | { type: 'ask_missing'; fields: Extraction['missingFields'] }
  | { type: 'send_card'; draft: ConvDraft; offerAdmin: boolean }
  | { type: 'ask_correction' }
  | { type: 'ask_consent'; hasName: boolean }
  | { type: 'ask_contact' }
  /** Crea el reporte y le manda el link al vecino. */
  | {
      type: 'create_report';
      draft: ConvDraft;
      consent: { original: OriginalConsent; contactPublic: boolean };
    }
  | { type: 'send_menu' }
  | { type: 'send_closing' }
  | { type: 'ask_report' }
  | { type: 'ask_plate' }
  | { type: 'send_daily_limit' }
  | { type: 'answer_plate_query'; plate: string }
  | { type: 'handoff' }
  | { type: 'mark_resolved' }
  | { type: 'send_did_not_understand' };

export const DAILY_REPORT_LIMIT = 5;
const ADMIN_OFFER_AFTER_CORRECTIONS = 2;

export interface StepResult {
  next: ConvSnapshot;
  actions: BotAction[];
}

const noop = (s: ConvSnapshot): StepResult => ({ next: s, actions: [] });

/** Lo que el bot pregunta en cada estado: la ficha, los permisos (de a uno: primero el texto, después el contacto) o el menú. */
function questionFor(s: ConvSnapshot): BotAction {
  if (s.state === 'awaiting_confirmation') {
    return { type: 'send_card', draft: s.draft, offerAdmin: s.correctionCount >= ADMIN_OFFER_AFTER_CORRECTIONS };
  }
  if (s.state !== 'awaiting_consent') return { type: 'send_menu' };
  if (s.draft.consent?.original) return { type: 'ask_contact' };
  return { type: 'ask_consent', hasName: !!s.draft.extraction.authorNameInText };
}

const ask = (next: ConvSnapshot, before: BotAction[] = []): StepResult => ({
  next,
  actions: [...before, questionFor(next)],
});

const handoff = ({ correctionCount, failedAttempts }: Counters, before: BotAction[] = []): StepResult => ({
  next: { state: 'handoff', correctionCount, failedAttempts },
  actions: [...before, { type: 'handoff' }],
});

/** Pide la patente; si había un borrador en curso, lo conserva. */
const askPlate = (s: ConvSnapshot): StepResult => ({
  next: s.state === 'idle' ? { ...s, state: 'awaiting_plate' } : s,
  actions: [{ type: 'ask_plate' }],
});

/** Deja de esperar una patente; cualquier otro estado queda igual. */
const leavePlate = (s: ConvSnapshot): ConvSnapshot => (s.state === 'awaiting_plate' ? { ...s, state: 'idle' } : s);

function stepExtraction(s0: ConvSnapshot, e: Extract<ConvEvent, { type: 'extraction' }>): StepResult {
  const x = e.extraction;
  // Esperando una patente llegó otra cosa: se atiende como en idle.
  const s = leavePlate(s0);
  const recognized: ConvSnapshot = { ...s, failedAttempts: 0 };

  switch (x.intent) {
    case 'plate_query': {
      // R30: solo se contesta sobre una patente que normaliza; si no, se la pide. Nunca "no hay reportes" a ciegas.
      const plate = x.queriedPlate ? normalizePlate(x.queriedPlate) : null;
      return plate ? { next: recognized, actions: [{ type: 'answer_plate_query', plate }] } : askPlate(recognized);
    }
    case 'resolved':
      return { next: recognized, actions: [{ type: 'mark_resolved' }] };
    case 'admin_request':
      return handoff(recognized);
    case 'smalltalk':
      return stepSmalltalk(recognized, e.afterReport);
    case 'report':
    case 'correction':
      return stepReport(recognized, e);
    // R29: spam no cuenta ni resetea; unclear es lo único que suma al "no entendí 2 veces seguidas".
    case 'spam':
      // Se ignora en silencio: sin respuesta, sin handoff y sin push.
      return noop(s0);
    case 'unclear':
      return stepNotUnderstood(s);
  }
}

/** Saludo, "gracias", "ok" o un emoji: intención reconocida (R29). Nunca deriva. */
function stepSmalltalk(s: ConvSnapshot, afterReport: 'fresh' | 'closed' | undefined): StepResult {
  if (s.state === 'idle' && afterReport === 'fresh') return { next: s, actions: [{ type: 'send_closing' }] };
  if (s.state === 'idle' && afterReport === 'closed') return noop(s);
  return ask(s);
}

function stepNotUnderstood(s: ConvSnapshot): StepResult {
  // La pregunta de permiso se repite siempre, sin contar como fallo.
  if (s.state === 'awaiting_consent') return ask(s);
  const next = { ...s, failedAttempts: s.failedAttempts + 1 };
  return next.failedAttempts >= 2 ? handoff(next, [{ type: 'send_did_not_understand' }]) : ask(next);
}

function stepReport(s: ConvSnapshot, e: Extract<ConvEvent, { type: 'extraction' }>): StepResult {
  if (s.state === 'awaiting_consent') return ask(s);

  const x = e.extraction;
  const draft: ConvDraft = { extraction: x, geocode: e.geocode, askedMissing: s.draft?.askedMissing ?? false };
  // El 911 va una sola vez por borrador.
  const before: BotAction[] = x.emergencyNow && !s.draft?.extraction.emergencyNow ? [{ type: 'send_emergency' }] : [];

  if (s.state === 'awaiting_confirmation') {
    return ask({ ...s, draft, correctionCount: s.correctionCount + 1 }, before);
  }
  if (s.state === 'idle' && e.reportsToday >= DAILY_REPORT_LIMIT) {
    return { next: s, actions: [...before, { type: 'send_daily_limit' }] };
  }
  if (x.missingFields.length > 0 && !draft.askedMissing) {
    return {
      next: { ...s, state: 'awaiting_info', draft: { ...draft, askedMissing: true } },
      actions: [...before, { type: 'ask_missing', fields: x.missingFields }],
    };
  }
  return ask({ ...s, state: 'awaiting_confirmation', draft }, before);
}

function stepMenuChoice(s: ConvSnapshot, choice: MenuChoice): StepResult {
  switch (choice) {
    case 'report':
      // Reporte nuevo: si había un borrador a medias, se descarta.
      return { next: IDLE, actions: [{ type: 'ask_report' }] };
    case 'plate_query':
      return askPlate({ ...s, failedAttempts: 0 });
    case 'admin':
      return handoff({ ...s, failedAttempts: 0 });
  }
}

/** Lo que agrega al borrador cada botón de permiso. */
const CONSENT: Partial<Record<ButtonId, ConvDraft['consent']>> = {
  consent_with_name: { original: 'with_name' },
  consent_yes: { original: 'with_name' },
  consent_without_name: { original: 'without_name' },
  consent_no: { original: 'no' },
  contact_yes: { contactPublic: true },
  contact_no: { contactPublic: false },
};

/** Un botón que no corresponde al estado actual (de un mensaje viejo) se ignora. */
function stepButton(s: ConvSnapshot, id: ButtonId): StepResult {
  if (id === 'admin') return handoff(s);
  if (s.state === 'awaiting_confirmation') {
    if (id === 'confirm') return ask({ ...s, state: 'awaiting_consent' });
    if (id === 'correct') return { next: s, actions: [{ type: 'ask_correction' }] };
  }
  if (s.state !== 'awaiting_consent' || !CONSENT[id]) return noop(s);

  const consent = { ...s.draft.consent, ...CONSENT[id] };
  const draft: ConvDraft = { ...s.draft, consent };
  const { original, contactPublic } = consent;
  const { category } = draft.extraction;
  const contactPending = contactPublic === undefined && !!category && asksContactConsent(category);
  if (!original || contactPending) return ask({ ...s, draft });
  return {
    next: IDLE,
    actions: [{ type: 'create_report', draft, consent: { original, contactPublic: contactPublic ?? false } }],
  };
}

/** Núcleo puro de la conversación: decide el próximo estado y las acciones. Sin E/S. */
export function step(s: ConvSnapshot, e: ConvEvent): StepResult {
  if (s.state === 'handoff') return noop(s);
  switch (e.type) {
    case 'button':
      return stepButton(s, e.id);
    case 'extraction':
      return stepExtraction(s, e);
    case 'menu_choice':
      return stepMenuChoice(s, e.choice);
    case 'plate_reply':
      return { next: { ...leavePlate(s), failedAttempts: 0 }, actions: [{ type: 'answer_plate_query', plate: e.plate }] };
  }
}
