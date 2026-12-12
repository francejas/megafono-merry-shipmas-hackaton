/**
 * Filtro de texto del mapa instantáneo (spec 7.4), en código: corre sobre `summary` y `neutralDescription`
 * antes de guardar, junto con `stripName`. Lo que se puede detectar sin IA son los datos de contacto: emails
 * y secuencias de 8 o más dígitos con forma de teléfono (o de DNI/CUIT). Los nombres de terceros y las
 * acusaciones no tienen forma fija: esos los cubren el prompt y la retención de reportes delicados (`held`).
 *
 * No toca patentes (AB123CD, ABC123), años, alturas de 4 dígitos o menos, fechas (10/12/2026, 10.12.2026)
 * ni montos con `$`.
 */
export const REDACTED = '[dato oculto]';

const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/gu;

// Empieza en un dígito (o en `+`/`(` seguidos de dígito) y suma 8 o más dígitos, con espacios, guiones,
// puntos o paréntesis entre medio. No arranca pegado a una letra ni a otro dígito.
const PHONE_LIKE = /(?<![\p{L}\p{N}])(?:\+\s*)?\(?\d(?:[ \t.\-()]*\d){7,}/gu;

const DATE = /^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}$/;

function isAmount(text: string, offset: number): boolean {
  return /\$\s*$/.test(text.slice(Math.max(0, offset - 3), offset));
}

export function scrubPublicText(text: string): string {
  return text
    .replace(EMAIL, REDACTED)
    .replace(PHONE_LIKE, (match: string, offset: number, whole: string) => {
      if (DATE.test(match.trim())) return match;
      if (isAmount(whole, offset)) return match;
      return REDACTED;
    });
}
