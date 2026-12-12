import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifySignature } from '@/src/channels/whatsapp/verify';

const secret = 'test-secret';
const body = '{"hola":"mundo"}';
const sign = (b: string, s = secret) => `sha256=${createHmac('sha256', s).update(b).digest('hex')}`;

describe('verifySignature', () => {
  it('acepta una firma válida', () => {
    expect(verifySignature(body, sign(body), secret)).toBe(true);
  });
  it('rechaza una firma alterada', () => {
    const sig = sign(body);
    const tampered = sig.slice(0, -1) + (sig.endsWith('0') ? '1' : '0');
    expect(verifySignature(body, tampered, secret)).toBe(false);
  });
  it('rechaza si cambia el cuerpo o el secreto', () => {
    expect(verifySignature(body + ' ', sign(body), secret)).toBe(false);
    expect(verifySignature(body, sign(body, 'otro'), secret)).toBe(false);
  });
  it('rechaza header ausente o malformado sin lanzar', () => {
    expect(verifySignature(body, null, secret)).toBe(false);
    expect(verifySignature(body, '', secret)).toBe(false);
    expect(verifySignature(body, 'sha256=abc', secret)).toBe(false);
    expect(verifySignature(body, 'sha256=' + 'zz'.repeat(32), secret)).toBe(false);
    expect(verifySignature(body, sign(body).replace('sha256=', 'sha1='), secret)).toBe(false);
  });
});
