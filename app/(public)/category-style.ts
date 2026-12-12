import type { Category } from '@/src/domain/categories';

// Tres familias de color: seguridad (rojo), ciudad (mar) y vecinos (verde).
export type Tone = 'seguridad' | 'ciudad' | 'vecinos';

export const CATEGORY_TONE: Record<Category, Tone> = {
  robo: 'seguridad',
  avistamiento: 'seguridad',
  vehiculo_descartado: 'seguridad',
  actividad_sospechosa: 'seguridad',
  basura: 'ciudad',
  pozo: 'ciudad',
  luminaria: 'ciudad',
  vehiculo_abandonado: 'ciudad',
  patente: 'vecinos',
  objeto: 'vecinos',
  mascota: 'vecinos',
};

export const TONE_COLOR: Record<Tone, string> = {
  seguridad: '#b42318',
  ciudad: '#14303e',
  vecinos: '#1f7a5a',
};

export const GLYPH: Record<Category, string> = {
  robo: 'R',
  avistamiento: 'A',
  vehiculo_descartado: 'D',
  actividad_sospechosa: 'S',
  basura: 'B',
  pozo: 'P',
  luminaria: 'L',
  vehiculo_abandonado: 'V',
  patente: 'T',
  objeto: 'O',
  mascota: 'M',
};
