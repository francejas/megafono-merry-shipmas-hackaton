import { describe, expect, it } from 'vitest';
import {
  countsTowardBudget,
  step,
  type BotAction,
  type ButtonId,
  type ConvEvent,
  type ConvSnapshot,
} from '@/src/domain/conversation';
import type { Extraction } from '@/src/llm/schema';
import type { GeocodeResult } from '@/src/geocode/geocode';

const geo: GeocodeResult = { lat: -38, lng: -57.5, label: 'Güemes 1234', confidence: 0.9, source: 'google' };

function ext(over: Partial<Extraction> = {}): Extraction {
  return {
    intent: 'report',
    category: 'robo',
    summary: 'Robo de moto',
    neutralDescription: 'Robaron una moto',
    missingFields: [],
    sensitive: false,
    sensitiveReasons: [],
    emergencyNow: false,
    platesInImages: [],
    foreignWatermark: false,
    transcripts: [],
    ...over,
  };
}

function xev(over: Partial<Extraction> = {}, reportsToday = 0): ConvEvent {
  return { type: 'extraction', extraction: ext(over), geocode: geo, reportsToday };
}
const btn = (id: ButtonId): ConvEvent => ({ type: 'button', id });
const idle: ConvSnapshot = { state: 'idle', correctionCount: 0, failedAttempts: 0 };
const types = (a: BotAction[]) => a.map((x) => x.type);
const counted = (a: BotAction[]) => a.filter(countsTowardBudget).length;

describe('step: caso típico', () => {
  it('reporte completo: ficha, permiso, publicado = 3 mensajes contados (<= 4)', () => {
    const r1 = step(idle, xev());
    expect(types(r1.actions)).toEqual(['send_card']);
    expect(r1.next.state).toBe('awaiting_confirmation');
    const r2 = step(r1.next, btn('confirm'));
    expect(types(r2.actions)).toEqual(['ask_consent']);
    expect(r2.next.state).toBe('awaiting_consent');
    const r3 = step(r2.next, btn('consent_yes'));
    expect(types(r3.actions)).toEqual(['create_report', 'send_published']);
    expect(r3.next).toEqual({ state: 'idle', draft: undefined, correctionCount: 0, failedAttempts: 0 });
    const total = counted([...r1.actions, ...r2.actions, ...r3.actions]);
    expect(total).toBe(3);
    expect(total).toBeLessThanOrEqual(4);
  });

  it('con faltantes: pregunta todo junto y cuenta 4', () => {
    const r0 = step(idle, xev({ missingFields: ['location', 'when'] }));
    expect(r0.actions).toEqual([{ type: 'ask_missing', fields: ['location', 'when'] }]);
    expect(r0.next.state).toBe('awaiting_info');
    expect(r0.next.draft?.askedMissing).toBe(true);
    const r1 = step(r0.next, xev());
    expect(types(r1.actions)).toEqual(['send_card']);
    const r2 = step(r1.next, btn('confirm'));
    const r3 = step(r2.next, btn('consent_yes'));
    expect(counted([...r0.actions, ...r1.actions, ...r2.actions, ...r3.actions])).toBe(4);
  });

  it('pregunta faltantes una sola vez: si siguen, muestra la ficha igual', () => {
    const r0 = step(idle, xev({ missingFields: ['location'] }));
    const r1 = step(r0.next, xev({ missingFields: ['location'] }));
    expect(types(r1.actions)).toEqual(['send_card']);
    expect(r1.next.state).toBe('awaiting_confirmation');
  });

  it('mascota completa con contacto: <= 5 mensajes, una pregunta por vez', () => {
    const r1 = step(idle, xev({ category: 'mascota' }));
    const r2 = step(r1.next, btn('confirm'));
    const r3 = step(r2.next, btn('consent_yes'));
    expect(r3.actions).toEqual([{ type: 'ask_contact' }]);
    const r4 = step(r3.next, btn('contact_yes'));
    expect(types(r4.actions)).toEqual(['create_report', 'send_published']);
    const total = counted([...r1.actions, ...r2.actions, ...r3.actions, ...r4.actions]);
    expect(total).toBe(4);
    expect(total).toBeLessThanOrEqual(5);
  });
});

describe('step: emergencia y límite diario', () => {
  it('emergencyNow: primera acción send_emergency, que no cuenta', () => {
    const r = step(idle, xev({ emergencyNow: true }));
    expect(r.actions[0]).toEqual({ type: 'send_emergency' });
    expect(types(r.actions)).toEqual(['send_emergency', 'send_card']);
    expect(countsTowardBudget(r.actions[0])).toBe(false);
  });

  it('reportsToday = 5 con reporte nuevo: solo send_daily_limit, estado idle', () => {
    const r = step(idle, xev({}, 5));
    expect(types(r.actions)).toEqual(['send_daily_limit']);
    expect(r.next.state).toBe('idle');
    expect(r.next.draft).toBeUndefined();
  });

  it('límite diario con emergencia: 911 primero, luego límite', () => {
    const r = step(idle, xev({ emergencyNow: true }, 5));
    expect(types(r.actions)).toEqual(['send_emergency', 'send_daily_limit']);
  });

  it('emergencia con faltantes: send_emergency y ask_missing en ese orden', () => {
    const r = step(idle, xev({ emergencyNow: true, missingFields: ['location'] }));
    expect(types(r.actions)).toEqual(['send_emergency', 'ask_missing']);
  });

  it('no repite el 911 si el draft anterior ya lo tenía', () => {
    const r0 = step(idle, xev({ emergencyNow: true, missingFields: ['location'] }));
    const r1 = step(r0.next, xev({ emergencyNow: true }));
    expect(types(r1.actions)).toEqual(['send_card']);
  });

  it('el límite no aplica a una corrección', () => {
    const c = step(idle, xev()).next;
    const r = step(c, xev({ summary: 'otro' }, 5));
    expect(types(r.actions)).toEqual(['send_card']);
  });
});

describe('step: correcciones', () => {
  it('texto en awaiting_confirmation: ficha nueva, correctionCount + 1, sin reporte', () => {
    const c = step(idle, xev()).next;
    const r = step(c, xev({ summary: 'Robo de auto' }));
    expect(types(r.actions)).toEqual(['send_card']);
    expect(r.next.correctionCount).toBe(1);
    expect(r.next.state).toBe('awaiting_confirmation');
    expect(r.next.draft?.extraction.summary).toBe('Robo de auto');
    expect(types(r.actions)).not.toContain('create_report');
  });

  it('intent correction también corrige', () => {
    const c = step(idle, xev()).next;
    expect(step(c, xev({ intent: 'correction' })).next.correctionCount).toBe(1);
  });

  it('smalltalk en la ficha conserva el draft y repite la ficha, sin contar como fallo (R29)', () => {
    const c = step(idle, xev({ category: 'pozo', summary: 'Pozo grande' })).next;
    const r = step(c, xev({ intent: 'smalltalk', category: undefined, summary: 'hola' }));
    expect(r.actions).toEqual([{ type: 'send_card', draft: c.draft, offerAdmin: false }]);
    expect(r.next.draft?.extraction.category).toBe('pozo');
    expect(r.next.draft?.extraction.summary).toBe('Pozo grande');
    expect(r.next.correctionCount).toBe(0);
    expect(r.next.failedAttempts).toBe(0);
    expect(r.next.state).toBe('awaiting_confirmation');
  });

  it('unclear en la ficha conserva el draft y repite la ficha; el segundo seguido: no entendí + handoff', () => {
    const c = step(idle, xev()).next;
    const r1 = step(c, xev({ intent: 'unclear' }));
    expect(r1.actions).toEqual([{ type: 'send_card', draft: c.draft, offerAdmin: false }]);
    expect(r1.next.failedAttempts).toBe(1);
    const r2 = step(r1.next, xev({ intent: 'unclear' }));
    expect(types(r2.actions)).toEqual(['send_did_not_understand', 'handoff']);
    expect(r2.next.state).toBe('handoff');
  });

  it('spam en la ficha se ignora: sin acciones, sin tocar el draft ni los fallos', () => {
    const c = step(idle, xev()).next;
    const r = step(c, xev({ intent: 'spam' }));
    expect(r.actions).toEqual([]);
    expect(r.next).toEqual(c);
  });

  it('corrección que revela emergencia por primera vez manda 911 antes de la ficha', () => {
    const c = step(idle, xev()).next;
    const r = step(c, xev({ emergencyNow: true }));
    expect(types(r.actions)).toEqual(['send_emergency', 'send_card']);
    const r2 = step(r.next, xev({ emergencyNow: true }));
    expect(types(r2.actions)).toEqual(['send_card']);
  });

  it('con correctionCount 2 y otra corrección, la ficha ofrece admin', () => {
    let s = step(idle, xev()).next;
    const r1 = step(s, xev());
    expect(r1.actions[0]).toMatchObject({ type: 'send_card', offerAdmin: false });
    s = step(r1.next, xev()).next;
    expect(s.correctionCount).toBe(2);
    const r3 = step(s, xev());
    expect(r3.actions[0]).toMatchObject({ type: 'send_card', offerAdmin: true });
    expect(r3.next.correctionCount).toBe(3);
  });

  it('botón correct pide qué cambiar y no cambia el estado', () => {
    const c = step(idle, xev()).next;
    const r = step(c, btn('correct'));
    expect(r.actions).toEqual([{ type: 'ask_correction' }]);
    expect(r.next).toEqual(c);
  });

  it('botón admin deriva en idle, awaiting_info y awaiting_consent', () => {
    const info = step(idle, xev({ missingFields: ['what'] })).next;
    const consent = step(step(idle, xev()).next, btn('confirm')).next;
    for (const s of [idle, info, consent]) {
      const r = step(s, btn('admin'));
      expect(types(r.actions)).toEqual(['handoff']);
      expect(r.next.state).toBe('handoff');
    }
  });

  it('botón admin en la ficha deriva', () => {
    const c = step(idle, xev()).next;
    const r = step(c, btn('admin'));
    expect(types(r.actions)).toEqual(['handoff']);
    expect(r.next.state).toBe('handoff');
  });
});

describe('step: consentimiento', () => {
  function toConsent(over: Partial<Extraction> = {}): ConvSnapshot {
    const c = step(idle, xev(over)).next;
    return step(c, btn('confirm')).next;
  }

  it('con authorNameInText ofrece tres opciones', () => {
    const c = step(idle, xev({ authorNameInText: 'Juan' })).next;
    const r = step(c, btn('confirm'));
    expect(r.actions).toEqual([
      {
        type: 'ask_consent',
        options: ['consent_with_name', 'consent_without_name', 'consent_no'],
      },
    ]);
  });

  it('sin authorNameInText ofrece sí / no', () => {
    const c = step(idle, xev()).next;
    const r = step(c, btn('confirm'));
    expect(r.actions).toEqual([
      { type: 'ask_consent', options: ['consent_yes', 'consent_no'] },
    ]);
  });

  it('mascota: primero pregunta solo por el texto, no por el contacto', () => {
    const c = step(idle, xev({ category: 'mascota' })).next;
    const r = step(c, btn('confirm'));
    expect(types(r.actions)).toEqual(['ask_consent']);
  });

  it('pozo: sin pregunta de contacto, publica tras la primera respuesta', () => {
    const r = step(toConsent({ category: 'pozo' }), btn('consent_yes'));
    expect(types(r.actions)).toEqual(['create_report', 'send_published']);
  });

  it('texto con la de contacto pendiente re-emite ask_contact', () => {
    const r1 = step(toConsent({ category: 'mascota' }), btn('consent_yes'));
    const r2 = step(r1.next, xev({ intent: 'smalltalk' }));
    expect(r2.actions).toEqual([{ type: 'ask_contact' }]);
  });

  it('respuestas en cualquier orden: contacto primero', () => {
    const s = toConsent({ category: 'patente' });
    const r1 = step(s, btn('contact_no'));
    expect(types(r1.actions)).toEqual(['ask_consent']);
    expect(r1.next.state).toBe('awaiting_consent');
    const r2 = step(r1.next, btn('consent_without_name'));
    expect(r2.actions[0]).toMatchObject({
      type: 'create_report',
      consent: { original: 'without_name', contactPublic: false },
    });
    expect(r2.actions[1]).toEqual({ type: 'send_published' });
    expect(r2.next.state).toBe('idle');
  });

  it('respuestas en cualquier orden: original primero', () => {
    const s = toConsent({ category: 'objeto' });
    const r1 = step(s, btn('consent_no'));
    expect(r1.actions).toEqual([{ type: 'ask_contact' }]);
    const r2 = step(r1.next, btn('contact_yes'));
    expect(r2.actions[0]).toMatchObject({
      type: 'create_report',
      consent: { original: 'no', contactPublic: true },
    });
  });

  it('consent_yes se guarda como with_name y consent_with_name también', () => {
    const r = step(toConsent(), btn('consent_yes'));
    expect(r.actions[0]).toMatchObject({ consent: { original: 'with_name', contactPublic: false } });
    const r2 = step(toConsent({ authorNameInText: 'Ana' }), btn('consent_with_name'));
    expect(r2.actions[0]).toMatchObject({ consent: { original: 'with_name' } });
  });

  it('create_report lleva el draft', () => {
    const r = step(toConsent(), btn('consent_yes'));
    expect(r.actions[0]).toMatchObject({ draft: { geocode: geo } });
  });

  it('texto en awaiting_consent re-emite ask_consent', () => {
    const s = toConsent();
    const r = step(s, xev({ intent: 'smalltalk' }));
    expect(types(r.actions)).toEqual(['ask_consent']);
    expect(r.next.state).toBe('awaiting_consent');
  });
});

describe('step: intents globales', () => {
  it('plate_query responde con la patente normalizada y conserva estado y draft', () => {
    const c = step(idle, xev()).next;
    const r = step(c, xev({ intent: 'plate_query', queriedPlate: 'ab 123-cd' }));
    expect(r.actions).toEqual([{ type: 'answer_plate_query', plate: 'AB123CD' }]);
    expect(r.next.state).toBe('awaiting_confirmation');
    expect(r.next.draft).toEqual(c.draft);
  });

  it('plate_query sin patente o con una que no normaliza pide la patente y espera (R30)', () => {
    for (const queriedPlate of [undefined, 'AB12CD']) {
      const r = step(idle, xev({ intent: 'plate_query', queriedPlate }));
      expect(r.actions).toEqual([{ type: 'ask_plate' }]);
      expect(r.next.state).toBe('awaiting_plate');
    }
  });

  it('awaiting_plate: la patente que llega se contesta y vuelve a idle', () => {
    const waiting = step(idle, xev({ intent: 'plate_query' })).next;
    const r = step(waiting, { type: 'plate_reply', plate: 'AB123CD' });
    expect(r.actions).toEqual([{ type: 'answer_plate_query', plate: 'AB123CD' }]);
    expect(r.next.state).toBe('idle');
  });

  it('awaiting_plate: otra cosa se atiende como en idle', () => {
    const waiting = step(idle, xev({ intent: 'plate_query' })).next;
    const r = step(waiting, xev());
    expect(types(r.actions)).toEqual(['send_card']);
    expect(r.next.state).toBe('awaiting_confirmation');
  });

  it('resolved da mark_resolved', () => {
    const r = step(idle, xev({ intent: 'resolved' }));
    expect(types(r.actions)).toEqual(['mark_resolved']);
    expect(r.next.state).toBe('idle');
  });

  it('admin_request da handoff con estado handoff', () => {
    const r = step(idle, xev({ intent: 'admin_request' }));
    expect(types(r.actions)).toEqual(['handoff']);
    expect(r.next.state).toBe('handoff');
  });

  it('countsTowardBudget: false para emergencia y acciones internas', () => {
    expect(countsTowardBudget({ type: 'send_emergency' })).toBe(false);
    expect(countsTowardBudget({ type: 'mark_resolved' })).toBe(false);
    expect(countsTowardBudget({ type: 'handoff' })).toBe(false);
    expect(countsTowardBudget({ type: 'send_menu' })).toBe(true);
    expect(countsTowardBudget({ type: 'send_published' })).toBe(true);
  });
});

describe('step: no entendió (R5 refinada por R29)', () => {
  it('unclear: menú, y a la segunda seguida no entendí + handoff juntos', () => {
    const r1 = step(idle, xev({ intent: 'unclear' }));
    expect(types(r1.actions)).toEqual(['send_menu']);
    expect(r1.next.failedAttempts).toBe(1);
    expect(r1.next.state).toBe('idle');
    const r2 = step(r1.next, xev({ intent: 'unclear' }));
    expect(types(r2.actions)).toEqual(['send_did_not_understand', 'handoff']);
    expect(r2.next.state).toBe('handoff');
  });

  it('smalltalk es una intención reconocida: menú y resetea los fallos', () => {
    const r1 = step(idle, xev({ intent: 'unclear' }));
    const r2 = step(r1.next, xev({ intent: 'smalltalk' }));
    expect(types(r2.actions)).toEqual(['send_menu']);
    expect(r2.next.failedAttempts).toBe(0);
    const r3 = step(r2.next, xev({ intent: 'smalltalk' }));
    expect(types(r3.actions)).toEqual(['send_menu']);
    expect(r3.next.state).toBe('idle');
  });

  it('smalltalk después de confirmar un reporte: una línea de cierre y después silencio', () => {
    const r1 = step(idle, { ...xev({ intent: 'smalltalk' }), afterReport: 'fresh' } as ConvEvent);
    expect(types(r1.actions)).toEqual(['send_closing']);
    const r2 = step(r1.next, { ...xev({ intent: 'smalltalk' }), afterReport: 'closed' } as ConvEvent);
    expect(r2.actions).toEqual([]);
    expect(r2.next.state).toBe('idle');
  });

  it('spam se ignora: sin respuesta, sin handoff y sin contar', () => {
    const r1 = step(idle, xev({ intent: 'spam' }));
    expect(r1.actions).toEqual([]);
    const r2 = step(r1.next, xev({ intent: 'spam' }));
    expect(r2.actions).toEqual([]);
    expect(r2.next).toEqual(idle);
  });

  it('un intent reconocido resetea failedAttempts', () => {
    const r1 = step(idle, xev({ intent: 'unclear' }));
    const r2 = step(r1.next, xev({ intent: 'plate_query', queriedPlate: 'AB123CD' }));
    expect(r2.next.failedAttempts).toBe(0);
    const r3 = step(r2.next, xev({ intent: 'unclear' }));
    expect(types(r3.actions)).toEqual(['send_menu']);
  });

  it('un reporte resetea failedAttempts', () => {
    const r1 = step(idle, xev({ intent: 'unclear' }));
    const r2 = step(r1.next, xev());
    expect(r2.next.failedAttempts).toBe(0);
  });
});

describe('step: menú numerado (R30)', () => {
  it('1 pide el reporte, 2 pide la patente y 3 deriva', () => {
    const r1 = step(idle, { type: 'menu_choice', choice: 'report' });
    expect(r1.actions).toEqual([{ type: 'ask_report' }]);
    expect(r1.next.state).toBe('idle');
    const r2 = step(idle, { type: 'menu_choice', choice: 'plate_query' });
    expect(r2.actions).toEqual([{ type: 'ask_plate' }]);
    expect(r2.next.state).toBe('awaiting_plate');
    const r3 = step(idle, { type: 'menu_choice', choice: 'admin' });
    expect(r3.actions).toEqual([{ type: 'handoff' }]);
    expect(r3.next.state).toBe('handoff');
  });

  it('1 con un borrador a medias empieza de cero', () => {
    const info = step(step(idle, xev({ missingFields: ['when'] })).next, xev({ intent: 'unclear' })).next;
    expect(step(info, { type: 'menu_choice', choice: 'report' }).next).toEqual(idle);
  });
});

describe('step: inertes', () => {
  it('llm_unavailable: sin acciones, estado igual', () => {
    const c = step(idle, xev()).next;
    const r = step(c, { type: 'llm_unavailable' });
    expect(r.actions).toEqual([]);
    expect(r.next).toEqual(c);
  });

  it('handoff y paused ignoran todo', () => {
    for (const state of ['handoff', 'paused'] as const) {
      const s: ConvSnapshot = { state, correctionCount: 0, failedAttempts: 0 };
      for (const e of [xev(), btn('confirm'), xev({ intent: 'admin_request' })]) {
        const r = step(s, e);
        expect(r.actions).toEqual([]);
        expect(r.next).toEqual(s);
      }
    }
  });

  it('botón viejo (confirm en idle) se ignora', () => {
    const r = step(idle, btn('confirm'));
    expect(r.actions).toEqual([]);
    expect(r.next).toEqual(idle);
  });

  it('botón de consentimiento en awaiting_confirmation se ignora', () => {
    const c = step(idle, xev()).next;
    const r = step(c, btn('consent_yes'));
    expect(r.actions).toEqual([]);
    expect(r.next).toEqual(c);
  });
});
