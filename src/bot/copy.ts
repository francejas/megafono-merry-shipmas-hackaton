import { needsNoIntervene, type Category } from '@/src/domain/categories';
import { NO_INTERVENE, categoryLabel } from '@/src/domain/texts';

export type ConfirmationDraft = {
  category: Category;
  subtype?: string;
  summary: string;
  when?: string;
  address?: string;
  vehicle?: string;
  plate?: string;
  originalText: string;
};

export type ConsentOptions = { hasName: boolean; asksContact: boolean };
export type PlateQueryMatch = { zone: string; when: string };
export type ConsentButton = { id: string; title: string };

const DENUNCIA_URL = 'https://seguridad.gba.gob.ar';

function listFields(fields: string[]): string {
  if (fields.length <= 1) return fields[0] ?? '';
  return `${fields.slice(0, -1).join(', ')} y ${fields[fields.length - 1]}`;
}

// Los campos que falta completar vienen de la extracción en clave; se muestran en castellano.
const MISSING_LABELS: Record<string, string> = {
  what: 'qué pasó',
  location: 'dónde fue',
  when: 'cuándo fue',
};

export const copy = {
  emergency911: () =>
    'Si lo que pasa es una emergencia en curso, Llamá al 911 ya. Después seguimos con tu reporte.',

  askMissing: (fields: string[]) =>
    `Gracias por avisar. Para completar el reporte, contame ${listFields(fields.map((f) => MISSING_LABELS[f] ?? f))}.`,

  confirmationCard: (d: ConfirmationDraft) => {
    const lines = [`Esto es lo que entendí (${categoryLabel(d.category, d.subtype)}):`, '', d.summary];
    if (d.when) lines.push(`Cuándo: ${d.when}`);
    if (d.address) lines.push(`Dónde: ${d.address}`);
    if (d.vehicle) lines.push(`Vehículo: ${d.vehicle}`);
    if (d.plate) lines.push(`Patente: ${d.plate}`);
    lines.push('', 'Mensaje original:', `"${d.originalText}"`, '', '¿Está todo bien?');
    return lines.join('\n');
  },

  consentQuestion: (opts: ConsentOptions): { text: string; buttons: ConsentButton[] } => {
    const buttons: ConsentButton[] = opts.hasName
      ? [
          { id: 'consent_with_name', title: 'Sí, con mi nombre' },
          { id: 'consent_without_name', title: 'Sí, sin mi nombre' },
          { id: 'consent_no', title: 'No publicar' },
        ]
      : [
          { id: 'consent_yes', title: 'Sí, publicar' },
          { id: 'consent_no', title: 'No' },
        ];
    let text = opts.hasName
      ? '¿Podemos publicar tu mensaje tal cual lo escribiste? Trae tu nombre: ¿lo dejamos o lo sacamos?'
      : '¿Podemos publicar tu mensaje tal cual lo escribiste?';
    if (opts.asksContact) {
      text += ' Además, ¿querés que tu WhatsApp aparezca como contacto?';
      buttons.push(
        { id: 'contact_yes', title: 'Mostrar mi WhatsApp' },
        { id: 'contact_no', title: 'No mostrar WhatsApp' },
      );
    }
    return { text, buttons };
  },

  contactQuestion: () => '¿Querés que tu WhatsApp aparezca como contacto en la publicación?',

  offerAdminLine: () => 'Si preferís, también podés hablar con un admin.',

  askCorrection: () => 'Decime qué querés cambiar.',

  resolvedAck: () => '¡Qué buena noticia! Lo marcamos como resuelto.',

  published: (reportUrl: string, opts: { category: Category; subtype?: string }) => {
    const parts = [`Listo, ya está en el mapa: ${reportUrl}`];
    if (opts.category === 'robo') {
      parts.push(`Si todavía no lo hiciste, te sugerimos hacer la denuncia formal en ${DENUNCIA_URL}`);
    }
    if (needsNoIntervene(opts.category)) parts.push(NO_INTERVENE);
    return parts.join('\n\n');
  },

  publishedInstagram: (permalink: string) => `¡Tu reporte salió en Instagram! ${permalink}`,

  menu: () =>
    'Hola, soy Megáfono, el bot de avisos vecinales de Mar del Plata. ¿Qué querés hacer? Respondé con el número.\n' +
    '1. Reportar algo\n2. Consultar una patente\n3. Hablar con un admin',

  askReport: () => 'Contame qué pasó, dónde y cuándo. Podés mandar texto, audio, fotos o tu ubicación.',

  askPlate: () => 'Pasame la patente que querés consultar, así: AB123CD.',

  closing: () => '¡Gracias a vos! Si pasa algo más, escribime por acá.',

  processingFailed: () =>
    'No pude procesar tu mensaje. Probá escribirlo de nuevo o elegí *Hablar con un administrador*.',

  dailyLimit: () =>
    'Llegaste al máximo de 5 reportes por hoy. Si es algo importante, puedo pasarte con un admin.',

  plateQueryResult: (m: PlateQueryMatch | null) =>
    m
      ? `Hay un reporte activo para esa patente: zona ${m.zone}, ${m.when}.`
      : 'No hay reportes activos para esa patente.',

  plateMatchNotice: (zone: string, when: string) =>
    `Alguien vio tu vehículo robado en ${zone}, ${when}. Avisamos a los administradores.\n\n${NO_INTERVENE}`,

  handoffAck: () => 'Listo, un admin te va a contestar por acá en breve.',

  didNotUnderstand: () =>
    'No te entendí bien. ¿Podés contarlo de otra forma? Si preferís, te paso con un admin.',
};
