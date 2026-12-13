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

type WithoutNull<T> = { [K in keyof T]: WithoutNull<Exclude<T[K], null>> };

export type Extraction = WithoutNull<z.infer<typeof ExtractionWireSchema>>;

/** Quita los `null` para que el resultado respete el tipo `Extraction` (campos ausentes = undefined). */
export function normalizeExtraction(raw: z.infer<typeof ExtractionWireSchema>): Extraction {
  // JSON.parse omite los campos para los que esta función devuelve undefined.
  return JSON.parse(JSON.stringify(raw), (_key, value) => value ?? undefined);
}
