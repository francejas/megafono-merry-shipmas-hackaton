export const CATEGORIES = [
  'robo', 'basura', 'pozo', 'luminaria', 'vehiculo_abandonado',
  'patente', 'objeto', 'mascota',
  'avistamiento', 'vehiculo_descartado', 'actividad_sospechosa',
] as const;

export type Category = (typeof CATEGORIES)[number];

export const ROBO_SUBTYPES = ['moto', 'auto', 'bicicleta', 'entradera', 'otro'] as const;

export function goesToChannel(c: Category, subtype?: string): boolean {
  if (c === 'robo') return subtype === 'moto' || subtype === 'auto';
  return c === 'avistamiento' || c === 'vehiculo_descartado' || c === 'actividad_sospechosa' || c === 'mascota';
}

export function needsNoIntervene(c: Category): boolean {
  return c === 'avistamiento' || c === 'vehiculo_descartado' || c === 'actividad_sospechosa';
}

/**
 * Problemas que siguen ahí hasta que alguien los arregla: no hace falta preguntar cuándo empezaron
 * para publicar el reporte.
 */
export function needsWhen(c: Category): boolean {
  return c !== 'pozo' && c !== 'basura' && c !== 'luminaria' && c !== 'vehiculo_abandonado';
}

export function asksContactConsent(c: Category): boolean {
  return c === 'patente' || c === 'objeto' || c === 'mascota';
}

export function matchesPlates(c: Category): boolean {
  return c === 'robo' || c === 'avistamiento' || c === 'vehiculo_descartado' || c === 'vehiculo_abandonado';
}
