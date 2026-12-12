import { describe, expect, it } from 'vitest';
import { REDACTED, scrubPublicText } from '@/src/domain/public-text';

describe('scrubPublicText (filtro de texto del mapa)', () => {
  it.each([
    ['Perro perdido, cualquier cosa al 2235551234', `Perro perdido, cualquier cosa al ${REDACTED}`],
    ['Llamar al +54 9 223 555-1234 si lo ven', `Llamar al ${REDACTED} si lo ven`],
    ['Tel (223) 555-1234.', `Tel ${REDACTED}.`],
    ['Avisar al 223.555.1234', `Avisar al ${REDACTED}`],
    ['Escribir a vecina.perro@gmail.com por favor', `Escribir a ${REDACTED} por favor`],
    ['Mail: ana_b+mdp@correo.com.ar', `Mail: ${REDACTED}`],
    ['Se encontró un DNI 30.123.456 en la vereda', `Se encontró un DNI ${REDACTED} en la vereda`],
    ['CUIT 20-30123456-7', `CUIT ${REDACTED}`],
  ])('oculta datos de contacto: %s', (input, expected) => {
    expect(scrubPublicText(input)).toBe(expected);
  });

  it.each([
    'Robo de moto AB123CD en Güemes',
    'Auto viejo patente ABC123 y moto 123ABC',
    'Moto Mercosur A123BCD',
    'Pasó en Av. Colón 2345, Mar del Plata',
    'Un Gol modelo 2015 robado en 2026',
    'Fue el 10/12/2026 a las 22:30',
    'Fue el 10.12.2026 de noche',
    'Calle 21 y Calle 482',
    'Ofrecen $15.000.000 de recompensa',
    'Entre Colón 1200 y 1300',
  ])('no toca patentes, años, alturas ni fechas: %s', (input) => {
    expect(scrubPublicText(input)).toBe(input);
  });
});
