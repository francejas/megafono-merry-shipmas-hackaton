import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Verifica `x-hub-signature-256` (`sha256=<hex>`): HMAC-SHA256 del cuerpo CRUDO con el app secret.
 * Nunca lanza: un header ausente o malformado da false.
 */
export function verifySignature(rawBody: string, header: string | null, appSecret: string): boolean {
  if (!header || !header.startsWith('sha256=')) return false;
  const received = header.slice('sha256='.length);
  if (!/^[0-9a-f]{64}$/i.test(received)) return false;
  const expected = createHmac('sha256', appSecret).update(rawBody, 'utf8').digest();
  const given = Buffer.from(received, 'hex');
  if (given.length !== expected.length) return false;
  return timingSafeEqual(given, expected);
}
