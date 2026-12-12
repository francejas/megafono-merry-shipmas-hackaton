import { describe, expect, it } from 'vitest';
import { copy } from '@/src/bot/copy';
import { NO_INTERVENE } from '@/src/domain/texts';

const draft = {
  category: 'robo' as const,
  subtype: 'moto',
  summary: 'Robo de moto.',
  when: 'ayer 22:30',
  address: 'Güemes 1234',
  originalText: 'me robaron la moto',
};

describe('copy', () => {
  it('emergency911 contiene Llamá al 911', () => {
    expect(copy.emergency911()).toContain('Llamá al 911');
  });

  it('published de robo sugiere la denuncia formal', () => {
    expect(copy.published('https://x/r/1', { category: 'robo' })).toContain(
      'https://seguridad.gba.gob.ar',
    );
  });

  it('published de avistamiento agrega NO_INTERVENE; de pozo no', () => {
    expect(copy.published('u', { category: 'avistamiento' })).toContain(NO_INTERVENE);
    expect(copy.published('u', { category: 'pozo' })).not.toContain(NO_INTERVENE);
  });

  it('confirmationCard tiene original, pregunta y campos presentes', () => {
    const t = copy.confirmationCard(draft);
    expect(t).toContain('Mensaje original:\n"me robaron la moto"');
    expect(t).toContain('¿Está todo bien?');
    expect(t).toContain('Güemes 1234');
    expect(t).not.toContain('Patente:');
  });

  it('consentQuestion con nombre: 3 botones; sin nombre: 2', () => {
    const ids = (hasName: boolean) =>
      copy.consentQuestion({ hasName, asksContact: false }).buttons.map((b) => b.id);
    expect(ids(true)).toEqual(['consent_with_name', 'consent_without_name', 'consent_no']);
    expect(ids(false)).toEqual(['consent_yes', 'consent_no']);
  });

  it('asksContact suma botones y pregunta de contacto', () => {
    const q = copy.consentQuestion({ hasName: false, asksContact: true });
    expect(q.buttons.map((b) => b.id)).toEqual([
      'consent_yes', 'consent_no', 'contact_yes', 'contact_no',
    ]);
    expect(q.text).toContain('WhatsApp');
  });

  it('títulos de botones ≤ 20 caracteres', () => {
    for (const hasName of [true, false]) {
      for (const asksContact of [true, false]) {
        for (const b of copy.consentQuestion({ hasName, asksContact }).buttons) {
          expect(b.title.length).toBeLessThanOrEqual(20);
        }
      }
    }
  });

  it('askMissing arma una sola pregunta', () => {
    const t = copy.askMissing(['dónde fue', 'a qué hora', 'la patente']);
    expect(t).toContain('dónde fue, a qué hora y la patente');
  });

  it('askMissing traduce las claves de campos faltantes', () => {
    expect(copy.askMissing(['location', 'when'])).toContain('dónde fue y cuándo fue');
  });

  it('contactQuestion, offerAdminLine, askCorrection y resolvedAck dicen lo pedido', () => {
    expect(copy.contactQuestion()).toContain('WhatsApp');
    expect(copy.offerAdminLine()).toContain('admin');
    expect(copy.askCorrection()).toContain('cambiar');
    expect(copy.resolvedAck()).toContain('resuelto');
  });

  it('plateQueryResult con y sin coincidencia', () => {
    const hit = copy.plateQueryResult({ zone: 'Güemes', when: '10/12' });
    expect(hit).toContain('Güemes');
    expect(hit).toContain('10/12');
    expect(copy.plateQueryResult(null)).toContain('No hay reportes activos');
  });

  it('plateMatchNotice termina con NO_INTERVENE', () => {
    const t = copy.plateMatchNotice('Centro', 'hoy 10:00');
    expect(t).toContain('Centro');
    expect(t.endsWith(NO_INTERVENE)).toBe(true);
  });

  it('menu, dailyLimit y handoffAck dicen lo pedido', () => {
    const m = copy.menu().toLowerCase();
    expect(m).toContain('reportar');
    expect(m).toContain('patente');
    expect(m).toContain('admin');
    expect(copy.dailyLimit()).toContain('5');
    expect(copy.dailyLimit()).toContain('admin');
    expect(copy.handoffAck()).toContain('admin');
  });

  it('textos nuevos del menú, la patente, el cierre y el error de la IA', () => {
    expect(copy.askPlate()).toMatch(/^Pasame la patente/);
    expect(copy.askPlate()).toContain('AB123CD');
    expect(copy.askReport().toLowerCase()).toContain('qué pasó');
    expect(copy.closing().length).toBeLessThan(80);
    expect(copy.processingFailed()).toBe(
      'No pude procesar tu mensaje. Probá escribirlo de nuevo o elegí *Hablar con un administrador*.',
    );
  });

  it('el menú se presenta como Megáfono, sin la marca vieja ni "Demo"', () => {
    expect(copy.menu()).toContain('Megáfono');
    expect(copy.menu()).not.toContain('Alertas MDP');
    expect(copy.menu()).not.toMatch(/\bdemo\b/i);
  });

  it('ningún texto menciona "Robos MDP"', () => {
    const all = [
      copy.emergency911(), copy.askMissing(['a']), copy.confirmationCard(draft),
      copy.consentQuestion({ hasName: true, asksContact: true }).text,
      copy.published('u', { category: 'robo' }), copy.menu(), copy.dailyLimit(),
      copy.plateQueryResult(null), copy.plateMatchNotice('z', 'w'),
      copy.handoffAck(), copy.didNotUnderstand(),
    ];
    for (const t of all) expect(t).not.toContain('Robos MDP');
  });
});
