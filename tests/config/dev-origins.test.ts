import { describe, expect, it } from 'vitest';
import { devOriginsFrom } from '@/src/config/dev-origins';

describe('devOriginsFrom (allowedDevOrigins para abrir el dev server por el túnel)', () => {
  it('habilita el host de PUBLIC_BASE_URL cuando es un túnel', () => {
    expect(devOriginsFrom('https://algo-raro.ngrok-free.dev')).toEqual(['algo-raro.ngrok-free.dev']);
  });

  it('ignora esquema, puerto y ruta', () => {
    expect(devOriginsFrom('https://demo.example.com:8443/admin?x=1')).toEqual(['demo.example.com']);
  });

  it('no agrega nada para localhost, 127.0.0.1, vacío o una URL inválida', () => {
    for (const v of ['http://localhost:3000', 'http://127.0.0.1:3000', '', undefined, 'no es una url']) {
      expect(devOriginsFrom(v)).toEqual([]);
    }
  });
});
