import type { ConversationState, OriginalConsent } from '@/src/db/schema';
import type { Extraction } from '@/src/llm/schema';
import type { GeocodeResult } from '@/src/geocode/geocode';
import { asksContactConsent } from '@/src/domain/categories';
import { normalizePlate } from '@/src/domain/plates';

export type { ConversationState } from '@/src/db/schema';

export type ButtonId =
  | 'confirm'
  | 'correct'
  | 'admin'
  | 'consent_with_name'
  | 'consent_without_name'
  | 'consent_yes'
  | 'consent_no'
  | 'contact_yes'
  | 'contact_no';

export interface ConvDraft {
  extraction: Extraction;
  geocode: GeocodeResult | null;
  askedMissing: boolean;
  consent?: { original?: OriginalConsent; contactPublic?: boolean };
}

export interface ConvSnapshot {
  state: ConversationState;
  draft?: ConvDraft;
  correctionCount: number;
  failedAttempts: number;
}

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
  | { type: 'plate_reply'; plate: string }
  | { type: 'llm_unavailable' };

export type BotAction =
  | { type: 'send_emergency' }
  | { type: 'ask_missing'; fields: Extraction['missingFields'] }
  | { type: 'send_card'; draft: ConvDraft; offerAdmin: boolean }
  | { type: 'ask_correction' }
  | { type: 'ask_consent'; options: ButtonId[] }
  | { type: 'ask_contact' }
  | {
      type: 'create_report';
      draft: ConvDraft;
      consent: { original: OriginalConsent; contactPublic: boolean };
    }
  | { type: 'send_published' }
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

/**
 * Cuenta los mensajes del flujo de reporte al vecino (el 911 no cuenta; create_report, mark_resolved
 * y handoff no son mensajes). La pregunta de contacto es un mensaje aparte (`ask_contact`) que se manda
 * recién cuando el vecino respondió la de publicar su texto: una pregunta por vez.
 */
export function countsTowardBudget(a: BotAction): boolean {
  return !(
    a.type === 'send_emergency' ||
    a.type === 'create_report' ||
    a.type === 'mark_resolved' ||
    a.type === 'handoff'
  );
}

function consentOptions(x: Extraction): ButtonId[] {
  return x.authorNameInText
    ? ['consent_with_name', 'consent_without_name', 'consent_no']
    : ['consent_yes', 'consent_no'];
}

/** La pregunta de consentimiento que falta, de a una: primero publicar el texto, después el contacto. */
function askConsentAction(draft: ConvDraft): BotAction {
  if (!draft.consent?.original) return { type: 'ask_consent', options: consentOptions(draft.extraction) };
  return { type: 'ask_contact' };
}

function noop(s: ConvSnapshot): StepResult {
  return { next: s, actions: [] };
}

/** Sin borrador en curso: un estado que no guarda nada del vecino. */
const isIdleLike = (s: ConvSnapshot) => s.state === 'idle' || s.state === 'awaiting_plate';

/** Pide la patente; si había un borrador en curso, lo conserva. */
function askPlate(s: ConvSnapshot): StepResult {
  return { next: isIdleLike(s) ? { ...s, state: 'awaiting_plate' } : s, actions: [{ type: 'ask_plate' }] };
}

function stepExtraction(s0: ConvSnapshot, e: Extract<ConvEvent, { type: 'extraction' }>): StepResult {
  const x = e.extraction;
  // Esperando una patente llegó otra cosa: se atiende como en idle.
  const s: ConvSnapshot = s0.state === 'awaiting_plate' ? { ...s0, state: 'idle' } : s0;
  // R29: spam no cuenta ni resetea; unclear es lo único que suma al "no entendí 2 veces seguidas".
  const recognized = x.intent !== 'spam' && x.intent !== 'unclear';
  const base: ConvSnapshot = recognized ? { ...s, failedAttempts: 0 } : s;

  switch (x.intent) {
    case 'plate_query': {
      // R30: solo se contesta sobre una patente que normaliza; si no, se la pide. Nunca "no hay reportes" a ciegas.
      const plate = x.queriedPlate ? normalizePlate(x.queriedPlate) : null;
      return plate ? { next: base, actions: [{ type: 'answer_plate_query', plate }] } : askPlate(base);
    }
    case 'resolved':
      return { next: base, actions: [{ type: 'mark_resolved' }] };
    case 'admin_request':
      return { next: { ...base, state: 'handoff' }, actions: [{ type: 'handoff' }] };
    case 'smalltalk':
      return stepSmalltalk(base, e.afterReport);
    case 'spam':
      // Se ignora en silencio: sin respuesta, sin handoff y sin push.
      return noop(s0);
    case 'unclear':
      return stepNotUnderstood(s);
    case 'report':
    case 'correction':
      return stepReportLike(base, e);
  }
}

/** Saludo, "gracias", "ok" o un emoji: intención reconocida (R29). Nunca deriva. */
function stepSmalltalk(s: ConvSnapshot, afterReport: 'fresh' | 'closed' | undefined): StepResult {
  if (s.state === 'awaiting_consent' && s.draft) return { next: s, actions: [askConsentAction(s.draft)] };
  if (s.state === 'awaiting_confirmation' && s.draft) {
    // Se conserva el draft y se repite la misma ficha.
    return {
      next: s,
      actions: [{ type: 'send_card', draft: s.draft, offerAdmin: s.correctionCount >= ADMIN_OFFER_AFTER_CORRECTIONS }],
    };
  }
  if (s.state === 'idle' && afterReport === 'fresh') return { next: s, actions: [{ type: 'send_closing' }] };
  if (s.state === 'idle' && afterReport === 'closed') return noop(s);
  return { next: s, actions: [{ type: 'send_menu' }] };
}

function stepMenuChoice(s: ConvSnapshot, choice: MenuChoice): StepResult {
  const base: ConvSnapshot = { ...s, failedAttempts: 0 };
  switch (choice) {
    case 'report':
      // Reporte nuevo: si había un borrador a medias, se descarta.
      return { next: { state: 'idle', correctionCount: 0, failedAttempts: 0 }, actions: [{ type: 'ask_report' }] };
    case 'plate_query':
      return askPlate(base);
    case 'admin':
      return { next: { ...base, state: 'handoff' }, actions: [{ type: 'handoff' }] };
  }
}

function stepNotUnderstood(s: ConvSnapshot): StepResult {
  if (s.state === 'awaiting_consent' && s.draft) {
    return { next: s, actions: [askConsentAction(s.draft)] };
  }
  if (s.state === 'awaiting_confirmation' && s.draft && s.failedAttempts + 1 < 2) {
    // Se conserva el draft y se repite la misma ficha.
    return {
      next: { ...s, failedAttempts: s.failedAttempts + 1 },
      actions: [
        { type: 'send_card', draft: s.draft, offerAdmin: s.correctionCount >= ADMIN_OFFER_AFTER_CORRECTIONS },
      ],
    };
  }
  const failed = s.failedAttempts + 1;
  if (failed >= 2) {
    return {
      next: { ...s, state: 'handoff', failedAttempts: failed },
      actions: [{ type: 'send_did_not_understand' }, { type: 'handoff' }],
    };
  }
  return { next: { ...s, failedAttempts: failed }, actions: [{ type: 'send_menu' }] };
}

function cardResult(s: ConvSnapshot, draft: ConvDraft, correctionCount: number, pre: BotAction[]): StepResult {
  return {
    next: { ...s, state: 'awaiting_confirmation', draft, correctionCount },
    actions: [
      ...pre,
      { type: 'send_card', draft, offerAdmin: correctionCount >= ADMIN_OFFER_AFTER_CORRECTIONS },
    ],
  };
}

function stepReportLike(s: ConvSnapshot, e: Extract<ConvEvent, { type: 'extraction' }>): StepResult {
  const x = e.extraction;

  if (s.state === 'awaiting_consent' && s.draft) {
    return { next: s, actions: [askConsentAction(s.draft)] };
  }

  if (s.state === 'awaiting_confirmation' && s.draft) {
    const draft: ConvDraft = { extraction: x, geocode: e.geocode, askedMissing: s.draft.askedMissing };
    const newAlert = x.emergencyNow && !s.draft.extraction.emergencyNow;
    return cardResult(s, draft, s.correctionCount + 1, newAlert ? [{ type: 'send_emergency' }] : []);
  }

  // idle o awaiting_info
  if (s.state === 'idle' && e.reportsToday >= DAILY_REPORT_LIMIT) {
    return {
      next: { ...s, state: 'idle', draft: undefined },
      actions: [...(x.emergencyNow ? [{ type: 'send_emergency' } as const] : []), { type: 'send_daily_limit' }],
    };
  }

  const alreadyAlerted = s.state === 'awaiting_info' && s.draft?.extraction.emergencyNow === true;
  const pre: BotAction[] = x.emergencyNow && !alreadyAlerted ? [{ type: 'send_emergency' }] : [];
  const askedBefore = s.state === 'awaiting_info' ? (s.draft?.askedMissing ?? false) : false;

  if (x.missingFields.length > 0 && !askedBefore) {
    const draft: ConvDraft = { extraction: x, geocode: e.geocode, askedMissing: true };
    return {
      next: { ...s, state: 'awaiting_info', draft },
      actions: [...pre, { type: 'ask_missing', fields: x.missingFields }],
    };
  }

  const draft: ConvDraft = { extraction: x, geocode: e.geocode, askedMissing: askedBefore };
  return cardResult(s, draft, s.correctionCount, pre);
}

function stepButton(s: ConvSnapshot, id: ButtonId): StepResult {
  if (id === 'admin') return { next: { ...s, state: 'handoff' }, actions: [{ type: 'handoff' }] };
  if (s.state === 'awaiting_confirmation' && s.draft) {
    if (id === 'confirm') {
      return {
        next: { ...s, state: 'awaiting_consent' },
        actions: [askConsentAction(s.draft)],
      };
    }
    if (id === 'correct') return { next: s, actions: [{ type: 'ask_correction' }] };
    return noop(s);
  }

  if (s.state === 'awaiting_consent' && s.draft) {
    const consent = { ...s.draft.consent };
    switch (id) {
      case 'consent_with_name':
      case 'consent_yes':
        consent.original = 'with_name';
        break;
      case 'consent_without_name':
        consent.original = 'without_name';
        break;
      case 'consent_no':
        consent.original = 'no';
        break;
      case 'contact_yes':
        consent.contactPublic = true;
        break;
      case 'contact_no':
        consent.contactPublic = false;
        break;
      default:
        return noop(s);
    }
    const draft: ConvDraft = { ...s.draft, consent };
    const category = draft.extraction.category;
    const asksContact = category ? asksContactConsent(category) : false;
    if (consent.original && (!asksContact || consent.contactPublic !== undefined)) {
      return {
        next: { state: 'idle', draft: undefined, correctionCount: 0, failedAttempts: 0 },
        actions: [
          {
            type: 'create_report',
            draft,
            consent: { original: consent.original, contactPublic: consent.contactPublic ?? false },
          },
          { type: 'send_published' },
        ],
      };
    }
    return { next: { ...s, draft }, actions: [askConsentAction(draft)] };
  }

  return noop(s);
}

/** Núcleo puro de la conversación: decide el próximo estado y las acciones. Sin E/S. */
export function step(s: ConvSnapshot, e: ConvEvent): StepResult {
  if (s.state === 'handoff' || s.state === 'paused') return noop(s);
  switch (e.type) {
    case 'llm_unavailable':
      return noop(s);
    case 'button':
      return stepButton(s, e.id);
    case 'extraction':
      return stepExtraction(s, e);
    case 'menu_choice':
      return stepMenuChoice(s, e.choice);
    case 'plate_reply':
      return {
        next: { ...s, state: s.state === 'awaiting_plate' ? 'idle' : s.state, failedAttempts: 0 },
        actions: [{ type: 'answer_plate_query', plate: e.plate }],
      };
  }
}
