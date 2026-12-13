import { describe, expect, it, vi } from 'vitest';
import { APICallError, UnsupportedFunctionalityError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { extract, LlmUnavailableError } from '@/src/llm/extract';
import { CATEGORIES } from '@/src/domain/categories';

const NOW = new Date('2026-12-10T15:00:00Z'); // 12:00 en Buenos Aires

const VALID = {
  intent: 'report',
  category: 'robo',
  subtype: 'moto',
  occurredAt: '2026-12-09T22:30:00-03:00',
  locationText: 'Güemes y Rivadavia',
  vehicle: { type: 'moto', brand: 'Honda', model: 'Wave', color: 'negra', plate: null },
  summary: 'Robo de una moto Honda Wave negra en Güemes y Rivadavia.',
  neutralDescription: 'Se llevaron una moto estacionada anoche.',
  missingFields: [],
  sensitive: false,
  sensitiveReasons: [],
  emergencyNow: false,
  authorNameInText: null,
  platesInImages: [],
  foreignWatermark: false,
  transcripts: [],
  queriedPlate: null,
};

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 20, text: 20, reasoning: undefined },
};

function okResult(body: unknown) {
  return {
    content: [{ type: 'text' as const, text: typeof body === 'string' ? body : JSON.stringify(body) }],
    finishReason: { unified: 'stop' as const, raw: undefined },
    usage,
    warnings: [],
  };
}

function apiError(statusCode: number, isRetryable = statusCode === 429 || statusCode >= 500) {
  return new APICallError({ message: `HTTP ${statusCode}`, url: 'https://example.test', requestBodyValues: {}, statusCode, isRetryable });
}

const input = { messages: [{ id: 'm1', kind: 'text', text: 'Me robaron la moto anoche en Güemes y Rivadavia' }], now: NOW };

function promptText(model: MockLanguageModelV4, call = 0): string {
  return JSON.stringify(model.doGenerateCalls[call]!.prompt);
}

describe('extract', () => {
  it('devuelve una Extraction válida y normaliza null a undefined', async () => {
    const model = new MockLanguageModelV4({ doGenerate: async () => okResult(VALID) });
    const out = await extract(input, { model });
    expect(out.intent).toBe('report');
    expect(out.category).toBe('robo');
    expect(out.vehicle?.brand).toBe('Honda');
    expect(out.vehicle && 'plate' in out.vehicle).toBe(false);
    expect('authorNameInText' in out).toBe(false);
    expect('queriedPlate' in out).toBe(false);
  });

  it('en categorías de problemas que persisten (pozo, basura, luminaria, abandonado) no pide "cuándo"', async () => {
    for (const category of ['pozo', 'basura', 'luminaria', 'vehiculo_abandonado'] as const) {
      const body = { ...VALID, category, subtype: null, vehicle: null, missingFields: ['when', 'location'] };
      const model = new MockLanguageModelV4({ doGenerate: async () => okResult(body) });
      const out = await extract(input, { model });
      expect(out.missingFields).toEqual(['location']);
    }
  });

  it('en un robo sigue pidiendo "cuándo" si falta', async () => {
    const body = { ...VALID, missingFields: ['when'] };
    const model = new MockLanguageModelV4({ doGenerate: async () => okResult(body) });
    const out = await extract(input, { model });
    expect(out.missingFields).toEqual(['when']);
  });

  it('el prompt aclara que una duración aproximada ya cuenta como "cuándo"', async () => {
    const model = new MockLanguageModelV4({ doGenerate: async () => okResult(VALID) });
    await extract(input, { model });
    expect(promptText(model)).toContain('hace una semana');
  });

  it('reintenta ante 429: 3 intentos con backoff y luego falla con error tipado', async () => {
    const err = apiError(429);
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        throw err;
      },
    });
    const sleep = vi.fn(async (_ms: number) => {});
    const promise = extract(input, { model, sleep });
    await expect(promise).rejects.toBeInstanceOf(LlmUnavailableError);
    await expect(promise).rejects.toMatchObject({ cause: err });
    expect(model.doGenerateCalls).toHaveLength(3);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([1000, 2000]);
  });

  it('se recupera si el segundo intento responde bien', async () => {
    let n = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        if (++n === 1) throw apiError(503);
        return okResult(VALID);
      },
    });
    const out = await extract(input, { model, sleep: async () => {} });
    expect(out.category).toBe('robo');
    expect(n).toBe(2);
  });

  it('un 400 no se reintenta: falla enseguida con 1 intento', async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        throw apiError(400);
      },
    });
    const sleep = vi.fn(async (_ms: number) => {});
    await expect(extract(input, { model, sleep })).rejects.toBeInstanceOf(LlmUnavailableError);
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it.each([
    ['no es JSON', 'esto no es json'],
    ['JSON que no respeta el esquema', { ...VALID, category: 'ovnis' }],
  ])('salida inválida (%s): se reintenta una vez y luego falla', async (_caso, body) => {
    const model = new MockLanguageModelV4({ doGenerate: async () => okResult(body) });
    const sleep = vi.fn(async (_ms: number) => {});
    await expect(extract(input, { model, sleep })).rejects.toBeInstanceOf(LlmUnavailableError);
    expect(model.doGenerateCalls).toHaveLength(2);
  });

  it('el prompt incluye la fecha en America/Argentina/Buenos_Aires y la lista exacta de categorías', async () => {
    const model = new MockLanguageModelV4({ doGenerate: async () => okResult(VALID) });
    await extract(input, { model });
    const prompt = promptText(model);
    expect(prompt).toContain('America/Argentina/Buenos_Aires');
    expect(prompt).toContain('jueves, 10 de diciembre de 2026');
    expect(prompt).toContain('12:00:00');
    for (const c of CATEGORIES) expect(prompt).toContain(`- ${c}:`);
    expect(prompt).toContain('[msg m1]');
    expect(prompt).toContain('Me robaron la moto');
  });

  it('manda el audio como parte de archivo y rotula el mensaje con su id', async () => {
    const model = new MockLanguageModelV4({ doGenerate: async () => okResult(VALID) });
    await extract(
      { messages: [{ id: 'aud-7', kind: 'audio', mediaBytes: new Uint8Array([1, 2, 3]), mimeType: 'audio/ogg' }], now: NOW },
      { model },
    );
    const user = model.doGenerateCalls[0]!.prompt.find((m) => m.role === 'user')!;
    const parts = user.content as { type: string; mediaType?: string; text?: string }[];
    const file = parts.find((p) => p.type === 'file');
    expect(file?.mediaType).toBe('audio/ogg');
    expect(parts.some((p) => p.type === 'text' && p.text?.includes('[msg aud-7]'))).toBe(true);
  });

  it('incluye el borrador previo como JSON cuando viene previousDraft', async () => {
    const model = new MockLanguageModelV4({ doGenerate: async () => okResult(VALID) });
    const previousDraft = await extract(input, { model });
    const model2 = new MockLanguageModelV4({ doGenerate: async () => okResult({ ...VALID, intent: 'correction' }) });
    const out = await extract(
      { messages: [{ id: 'm2', kind: 'text', text: 'No era negra, era roja' }], previousDraft, now: NOW },
      { model: model2 },
    );
    expect(out.intent).toBe('correction');
    const prompt = promptText(model2);
    expect(prompt).toContain('Borrador previo');
    expect(prompt).toContain('Robo de una moto Honda Wave negra');
    expect(prompt).toContain('No era negra, era roja');
  });

  it('un 400 es fatal; un 429 o 503 agotados no', async () => {
    const fatal = new MockLanguageModelV4({ doGenerate: async () => { throw apiError(400); } });
    await expect(extract(input, { model: fatal, sleep: async () => {} })).rejects.toMatchObject({ fatal: true });
    const busy = new MockLanguageModelV4({ doGenerate: async () => { throw apiError(503); } });
    await expect(extract(input, { model: busy, sleep: async () => {} })).rejects.toMatchObject({ fatal: false });
  });

  it('un 408 es transitorio: se reintenta', async () => {
    let n = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        if (++n === 1) throw apiError(408, false);
        return okResult(VALID);
      },
    });
    expect((await extract(input, { model, sleep: async () => {} })).category).toBe('robo');
    expect(n).toBe(2);
  });

  it('salida inválida repetida es fatal', async () => {
    const model = new MockLanguageModelV4({ doGenerate: async () => okResult('esto no es json') });
    await expect(extract(input, { model, sleep: async () => {} })).rejects.toMatchObject({ fatal: true });
  });

  it('una llamada colgada se corta por timeout y cuenta como transitoria', async () => {
    const model = new MockLanguageModelV4({
      doGenerate: ({ abortSignal }) =>
        new Promise((_, reject) => abortSignal?.addEventListener('abort', () => reject(abortSignal.reason))),
    });
    const err = await extract(input, { model, sleep: async () => {}, timeoutMs: 20 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmUnavailableError);
    expect(err).toMatchObject({ fatal: false });
    expect(model.doGenerateCalls).toHaveLength(3);
  });

  it('el timeout por defecto es de 30 s', async () => {
    const spy = vi.spyOn(AbortSignal, 'timeout');
    const model = new MockLanguageModelV4({ doGenerate: async () => okResult(VALID) });
    await extract(input, { model });
    expect(spy).toHaveBeenCalledWith(30_000);
    spy.mockRestore();
  });

  const withAudio = (text?: string) => ({
    messages: [
      { id: 'aud-1', kind: 'audio', mediaBytes: new Uint8Array([1, 2, 3]), mimeType: 'audio/ogg; codecs=opus' },
      ...(text ? [{ id: 'm2', kind: 'text', text }] : []),
    ],
    now: NOW,
  });
  const mediaError = () =>
    new APICallError({
      message: 'Unsupported MIME type: audio/ogg; codecs=opus',
      url: 'https://example.test',
      requestBodyValues: {},
      statusCode: 400,
      isRetryable: false,
    });

  it('si el tipo de archivo es el problema y hay texto, reintenta una vez solo con el texto', async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async (opts) => {
        const user = opts.prompt.find((m) => m.role === 'user')!;
        if ((user.content as { type: string }[]).some((p) => p.type === 'file')) throw mediaError();
        return okResult(VALID);
      },
    });
    const out = await extract(withAudio('Me robaron la moto en Güemes'), { model, sleep: async () => {} });
    expect(out.category).toBe('robo');
    expect(model.doGenerateCalls).toHaveLength(2);
  });

  it('un tipo de archivo no soportado sin texto es fatal, y también si falla de nuevo sin archivo', async () => {
    const onlyAudio = new MockLanguageModelV4({ doGenerate: async () => { throw mediaError(); } });
    await expect(extract(withAudio(), { model: onlyAudio, sleep: async () => {} })).rejects.toMatchObject({ fatal: true });
    expect(onlyAudio.doGenerateCalls).toHaveLength(1);
    const unsupported = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new UnsupportedFunctionalityError({ functionality: 'file media type' });
      },
    });
    await expect(extract(withAudio('hola'), { model: unsupported, sleep: async () => {} })).rejects.toMatchObject({ fatal: true });
    expect(unsupported.doGenerateCalls).toHaveLength(2);
  });
});
