import { z } from 'zod';
import { CATEGORIES } from '@/src/domain/categories';

const INTENTS = ['report', 'correction', 'plate_query', 'admin_request', 'resolved', 'smalltalk', 'spam', 'unclear'] as const;
const MISSING = ['location', 'when', 'what'] as const;
const SENSITIVE = ['accuses_person', 'minors', 'third_party_data'] as const;

/**
 * Forma que se le pide a Gemini. Los campos opcionales son `nullish` porque la salida
 * estructurada de Gemini suele devolver `null` en vez de omitirlos; `normalizeExtraction` los pasa a `undefined`.
 */
export const ExtractionWireSchema = z.object({
  intent: z.enum(INTENTS).describe('Intención del mensaje'),
  category: z.enum(CATEGORIES).nullish().describe('Categoría del reporte'),
  subtype: z.string().nullish().describe('Subtipo; en robo: moto, auto, bicicleta, entradera u otro'),
  occurredAt: z
    .string()
    .nullish()
    .describe('Fecha y hora del hecho en ISO 8601 con offset explícito, p. ej. 2026-12-09T22:30:00-03:00'),
  locationText: z.string().nullish().describe('Lugar tal como lo dijo el vecino'),
  vehicle: z
    .object({
      type: z.string().nullish(),
      brand: z.string().nullish(),
      model: z.string().nullish(),
      color: z.string().nullish(),
      plate: z.string().nullish(),
    })
    .nullish(),
  summary: z.string().describe('Resumen neutro de una línea, apto para publicar'),
  neutralDescription: z.string().describe('Descripción neutra más completa, sin nombres de terceros'),
  missingFields: z.array(z.enum(MISSING)),
  sensitive: z.boolean(),
  sensitiveReasons: z.array(z.enum(SENSITIVE)),
  emergencyNow: z.boolean(),
  authorNameInText: z.string().nullish(),
  platesInImages: z.array(z.string()),
  foreignWatermark: z.boolean(),
  transcripts: z.array(z.object({ messageId: z.string(), text: z.string() })),
  queriedPlate: z.string().nullish(),
});

const optionalStr = z.string().optional();

export const ExtractionSchema = z.object({
  intent: z.enum(INTENTS),
  category: z.enum(CATEGORIES).optional(),
  subtype: optionalStr,
  occurredAt: optionalStr,
  locationText: optionalStr,
  vehicle: z
    .object({ type: optionalStr, brand: optionalStr, model: optionalStr, color: optionalStr, plate: optionalStr })
    .optional(),
  summary: z.string(),
  neutralDescription: z.string(),
  missingFields: z.array(z.enum(MISSING)),
  sensitive: z.boolean(),
  sensitiveReasons: z.array(z.enum(SENSITIVE)),
  emergencyNow: z.boolean(),
  authorNameInText: optionalStr,
  platesInImages: z.array(z.string()),
  foreignWatermark: z.boolean(),
  transcripts: z.array(z.object({ messageId: z.string(), text: z.string() })),
  queriedPlate: optionalStr,
});

export type Extraction = z.infer<typeof ExtractionSchema>;

/** Quita los `null` para que el resultado respete el tipo `Extraction` (campos ausentes = undefined). */
export function normalizeExtraction(raw: unknown): unknown {
  if (Array.isArray(raw)) return raw.map(normalizeExtraction);
  if (raw !== null && typeof raw === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (v === null) continue;
      out[k] = normalizeExtraction(v);
    }
    return out;
  }
  return raw;
}
