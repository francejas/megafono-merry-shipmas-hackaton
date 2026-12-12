import { inArray, like } from 'drizzle-orm';
import sharp from 'sharp';
import { db } from '@/src/db/client';
import { contacts, reportMedia, reports, type OriginalConsent, type ReportStatus } from '@/src/db/schema';
import { deriveReportMedia } from '@/src/jobs/handlers/derive-media';
import { newMediaKey } from '@/src/media/storage';
import { deleteMediaFiles } from '@/src/demo/files';
import { getMediaStorage } from '@/src/media/storage-instance';
import { asksContactConsent, type Category } from '@/src/domain/categories';

export const SEED_PREFIX = 'seed-';

type DemoReport = {
  category: Category;
  subtype?: string;
  status?: ReportStatus;
  /** Antigüedad del hecho, en horas, respecto del momento de sembrar. */
  hoursAgo: number;
  lat: number;
  lng: number;
  address: string;
  summary: string;
  vehicle?: Record<string, string>;
  plate?: string;
  original?: string;
  consent?: OriginalConsent;
  contactPublic?: boolean;
  image?: boolean;
};

const approved = 'approved' as const;
const resolved = 'resolved' as const;

// Datos inventados y fijos: ningún nombre de persona ni teléfono real. Las coordenadas están en barrios
// de Mar del Plata (dentro de MDP_BOUNDS). Las patentes usan el formato vigente (AB123CD) o el viejo (ABC123).
export const DEMO_REPORTS: DemoReport[] = [
  // Robos de vehículo (el guion cruza la moto AB123CD)
  { category: 'robo', subtype: 'moto', hoursAgo: 5, lat: -38.0015, lng: -57.5528, address: 'Av. Independencia y Rivadavia, Centro',
    summary: 'Les robaron una moto Honda Wave roja estacionada en la vereda.', plate: 'AB123CD',
    vehicle: { type: 'moto', brand: 'Honda', model: 'Wave 110', color: 'roja', plate: 'AB123CD' } },
  { category: 'robo', subtype: 'moto', status: approved, hoursAgo: 30, lat: -38.0112, lng: -57.5488, address: 'Av. Colón y Güemes, Güemes',
    summary: 'Robaron una moto Yamaha YBR negra a la salida de un comercio.', plate: 'CD456EF', image: true,
    vehicle: { type: 'moto', brand: 'Yamaha', model: 'YBR 125', color: 'negra', plate: 'CD456EF' },
    original: 'Me robaron la moto en Colón y Güemes, la dejé 10 minutos nomás.', consent: 'without_name' },
  { category: 'robo', subtype: 'auto', status: approved, hoursAgo: 72, lat: -37.9795, lng: -57.569, address: 'Av. Constitución y Calle 20, Constitución',
    summary: 'Se llevaron un Fiat Cronos gris que estaba estacionado en la calle.', plate: 'AA789BB', image: true,
    vehicle: { type: 'auto', brand: 'Fiat', model: 'Cronos', color: 'gris', plate: 'AA789BB' },
    original: 'Esta mañana no estaba el auto donde lo había dejado anoche.', consent: 'without_name' },
  { category: 'robo', subtype: 'auto', hoursAgo: 190, lat: -38.0335, lng: -57.544, address: 'Calle Chile y Calle Almafuerte, Puerta del Mar',
    summary: 'Robaron un Volkswagen Gol blanco con patente vieja.', plate: 'GHI456',
    vehicle: { type: 'auto', brand: 'Volkswagen', model: 'Gol', color: 'blanco', plate: 'GHI456' } },
  { category: 'robo', subtype: 'moto', hoursAgo: 290, lat: -38.0085, lng: -57.5712, address: 'Calle Alvarado y Calle Falucho, San Juan',
    summary: 'Robaron una moto Zanella azul de la puerta de una casa.', plate: 'EF234GH',
    vehicle: { type: 'moto', brand: 'Zanella', model: 'ZB 110', color: 'azul', plate: 'EF234GH' } },
  { category: 'robo', subtype: 'bicicleta', hoursAgo: 50, lat: -37.989, lng: -57.5445, address: 'Av. Peralta Ramos y Alem, La Perla',
    summary: 'Se llevaron una bicicleta rodado 29 que estaba atada afuera de un local.' },
  { category: 'robo', subtype: 'entradera', hoursAgo: 480, lat: -38.0055, lng: -57.579, address: 'Av. Libertad y Av. Carlos Tejedor, Libertad',
    summary: 'Hubo una entradera en una casa de la zona, a la tarde.' },
  { category: 'robo', subtype: 'otro', status: resolved, hoursAgo: 350, lat: -38.003, lng: -57.5505, address: 'Calle San Luis y Salta, Centro',
    summary: 'Robaron una mochila en la parada del colectivo. La persona la recuperó.' },
  // Basura
  { category: 'basura', status: approved, hoursAgo: 14, lat: -38.0235, lng: -57.581, address: 'Calle Edison y Av. Jorge Newbery, Juramento',
    summary: 'Hay un basural en la esquina, con bolsas y escombros desde hace varios días.', image: true,
    original: 'Hay un montón de basura en la esquina, hace una semana que nadie la levanta.', consent: 'no' },
  { category: 'basura', hoursAgo: 120, lat: -38.0085, lng: -57.543, address: 'Calle Olavarría y Calle Rawson, Los Troncos',
    summary: 'Volcaron escombros y ramas sobre la vereda.' },
  // Pozos
  { category: 'pozo', status: approved, hoursAgo: 26, lat: -38.0042, lng: -57.5495, address: 'Av. Independencia y Av. Colón, Centro',
    summary: 'Hay un pozo grande en el carril de la derecha, a la altura de la plaza.', image: true },
  { category: 'pozo', hoursAgo: 9, lat: -38.029, lng: -57.5655, address: 'Calle Belgrano y Calle Brown, Malvinas',
    summary: 'Pozo profundo en el cruce, los autos lo esquivan y frenan de golpe.' },
  { category: 'pozo', hoursAgo: 240, lat: -38.0725, lng: -57.5735, address: 'Calle 33 y Calle 12, Bosque Peralta Ramos',
    summary: 'Pozo sobre la colectora, cerca de la parada.' },
  // Luminarias
  { category: 'luminaria', hoursAgo: 60, lat: -37.9605, lng: -57.5525, address: 'Av. Champagnat y Calle 28, Faro Norte',
    summary: 'Hace una semana que no funciona la luz de la cuadra y de noche queda muy oscuro.' },
  { category: 'luminaria', status: resolved, hoursAgo: 400, lat: -37.999, lng: -57.5612, address: 'Calle Rawson y Calle Primera Junta, Parque Luro',
    summary: 'Una luminaria titilaba toda la noche. Ya la arreglaron.' },
  // Vehículos abandonados
  { category: 'vehiculo_abandonado', hoursAgo: 100, lat: -38.0105, lng: -57.569, address: 'Calle Falucho y Calle Sarmiento, San Juan',
    summary: 'Hay un auto sin ruedas y con los vidrios rotos hace meses en la cuadra.' },
  { category: 'vehiculo_abandonado', hoursAgo: 310, lat: -38.03, lng: -57.547, address: 'Calle Gascón y Av. Peralta Ramos, Puerta del Mar',
    summary: 'Un utilitario abandonado ocupa un lugar de estacionamiento desde hace semanas.', plate: 'JKL012',
    vehicle: { type: 'utilitario', color: 'blanco', plate: 'JKL012' } },
  // Patentes encontradas
  { category: 'patente', hoursAgo: 22, lat: -38.0022, lng: -57.555, address: 'Calle Mitre y San Martín, Centro',
    summary: 'Encontraron una patente tirada en la vereda.', plate: 'PQR789', contactPublic: true },
  { category: 'patente', hoursAgo: 200, lat: -38.003, lng: -57.584, address: 'Av. Juan B. Justo y Calle 3 de Febrero, Libertad',
    summary: 'Apareció una patente al costado de la ruta.', plate: 'MN345OP', contactPublic: true },
  // Objetos
  { category: 'objeto', hoursAgo: 40, lat: -38.0385, lng: -57.5335, address: 'Av. Martínez de Hoz y Calle Lamadrid, Playa Grande',
    summary: 'Se encontró un bolso azul olvidado en la parada del colectivo.', contactPublic: true },
  { category: 'objeto', hoursAgo: 170, lat: -38.005, lng: -57.5545, address: 'Calle Moreno y Corrientes, Centro',
    summary: 'Alguien perdió un celular en la plaza y quiere recuperarlo.' },
  // Mascotas
  { category: 'mascota', status: approved, hoursAgo: 11, lat: -37.9335, lng: -57.5845, address: 'Calle 21 y Calle 482, Camet',
    summary: 'Se perdió un perro mestizo marrón con collar rojo. Responde al nombre de Toby.', contactPublic: true,
    original: 'Se me perdió el perro, es marrón y tiene collar rojo.', consent: 'without_name' },
  { category: 'mascota', hoursAgo: 85, lat: -38.027, lng: -57.569, address: 'Calle Almirante Brown y Calle Belgrano, Malvinas',
    summary: 'Encontraron una gata gris, mansa, deambulando por la cuadra.' },
  // Avistamientos
  { category: 'avistamiento', status: approved, hoursAgo: 8, lat: -38.025, lng: -57.5425, address: 'Av. Peralta Ramos y Calle Ayacucho, Puerta del Mar',
    summary: 'Vieron una camioneta gris con patente tapada dando vueltas por la zona.', plate: 'ST567UV',
    vehicle: { type: 'camioneta', color: 'gris', plate: 'ST567UV' },
    original: 'Vi una camioneta gris que daba vueltas, tenía la patente tapada.', consent: 'no' },
  { category: 'avistamiento', hoursAgo: 36, lat: -37.9925, lng: -57.541, address: 'Av. Peralta Ramos y Calle Tres Arroyos, La Perla',
    summary: 'Vieron un auto negro estacionado en la esquina, con gente adentro, durante varias horas.' },
  { category: 'avistamiento', hoursAgo: 160, lat: -38.0015, lng: -57.576, address: 'Calle Gutenberg y Av. Fortunato de la Plaza, Libertad',
    summary: 'Una moto sin patente pasó varias veces por la calle en la noche.' },
  // Vehículos descartados
  { category: 'vehiculo_descartado', hoursAgo: 18, lat: -38.069, lng: -57.576, address: 'Calle 14 y Calle 35, Bosque Peralta Ramos',
    summary: 'Dejaron una moto con signos de haber sido forzada en un baldío.', plate: 'XY890ZW',
    vehicle: { type: 'moto', color: 'negra', plate: 'XY890ZW' } },
  { category: 'vehiculo_descartado', hoursAgo: 260, lat: -38.0105, lng: -57.54, address: 'Calle Olazábal y Calle Roca, Los Troncos',
    summary: 'Hay un auto quemado al costado del camino, sin patente a la vista.' },
  // Actividad sospechosa
  { category: 'actividad_sospechosa', hoursAgo: 3, lat: -38.0, lng: -57.553, address: 'Calle Entre Ríos y Av. Independencia, Centro',
    summary: 'Gente probando las puertas de varios autos estacionados en la cuadra.' },
  { category: 'actividad_sospechosa', hoursAgo: 140, lat: -38.0215, lng: -57.579, address: 'Calle Strobel y Av. Juramento, Juramento',
    summary: 'Movimiento raro de personas en una casa que parece deshabitada.' },
];

/** Placa simple con el texto "Imagen de ejemplo" y la marca (se genera al sembrar, no se versionan fotos). */
async function exampleImage(label: string): Promise<Uint8Array> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900" viewBox="0 0 1200 900">
  <rect width="1200" height="900" fill="#1f3a5f"/>
  <rect x="40" y="40" width="1120" height="820" fill="none" stroke="#9fb8d8" stroke-width="6" stroke-dasharray="24 16"/>
  <text x="600" y="400" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="96" font-weight="700" fill="#ffffff">Imagen de ejemplo</text>
  <text x="600" y="500" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="52" fill="#cfe0f5">${label}</text>
  <text x="600" y="800" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="40" fill="#9fb8d8">Megáfono · Foto de ejemplo</text>
</svg>`;
  return new Uint8Array(await sharp(Buffer.from(svg)).jpeg({ quality: 85 }).toBuffer());
}

/** Borra lo sembrado antes (reportes, imágenes y contactos `seed-NN`). Devuelve cuántos reportes borró. */
export async function removeSeeded(): Promise<number> {
  const seeded = await db.select({ id: contacts.id }).from(contacts).where(like(contacts.externalId, `${SEED_PREFIX}%`));
  if (seeded.length === 0) return 0;
  const contactIds = seeded.map((c) => c.id);
  const keys = new Set<string>();
  const deleted = await db.transaction(async (tx) => {
    const reps = await tx.select({ id: reports.id }).from(reports).where(inArray(reports.contactId, contactIds));
    if (reps.length > 0) {
      const media = await tx
        .select({ o: reportMedia.originalKey, d: reportMedia.derivedKey })
        .from(reportMedia)
        .where(inArray(reportMedia.reportId, reps.map((r) => r.id)));
      for (const m of media) {
        keys.add(m.o);
        if (m.d) keys.add(m.d);
      }
      await tx.delete(reports).where(inArray(reports.contactId, contactIds));
    }
    await tx.delete(contacts).where(inArray(contacts.id, contactIds));
    return reps.length;
  });
  await deleteMediaFiles(keys);
  return deleted;
}

export type SeedOptions = {
  /** Siembra todo menos el robo de la moto AB123CD (para la toma completa 1, 2 y 4: ahí lo carga el vecino). */
  withoutAb123cd?: boolean;
};

export const AB123CD = 'AB123CD';

/**
 * Siembra los 30 reportes inventados (29 con `withoutAb123cd`). Es idempotente: antes borra lo sembrado por una corrida anterior
 * (contactos `seed-NN` con sus reportes), así que correrlo dos veces deja 30 reportes, no 60.
 */
export async function seedDemo(opts: SeedOptions = {}): Promise<{ reports: number; images: number }> {
  await removeSeeded();
  const rowsToSeed = opts.withoutAb123cd ? DEMO_REPORTS.filter((d) => d.plate !== AB123CD) : DEMO_REPORTS;
  const now = Date.now();
  const storage = getMediaStorage();
  const withImage: string[] = [];
  const written: string[] = [];

  try {
    await db.transaction(async (tx) => {
      for (const [i, d] of rowsToSeed.entries()) {
        const n = String(i + 1).padStart(2, '0');
        const status = d.status ?? 'visible';
        const consent = asksContactConsent(d.category) && (d.contactPublic ?? false);
        const occurredAt = new Date(now - d.hoursAgo * 3_600_000);
        const createdAt = new Date(occurredAt.getTime() + 15 * 60_000);
        const [contact] = await tx
          .insert(contacts)
          .values({
            channel: 'whatsapp',
            externalId: `${SEED_PREFIX}${n}`,
            // Número con abonado que empieza en 0: no se puede asignar, no es de nadie real.
            phone: consent ? `54922300000${n}` : null,
            displayName: null,
          })
          .returning();
        const [report] = await tx
          .insert(reports)
          .values({
            contactId: contact!.id,
            category: d.category,
            subtype: d.subtype ?? null,
            status,
            occurredAt,
            lat: d.lat,
            lng: d.lng,
            addressText: d.address,
            locationConfidence: 0.9,
            summary: d.summary,
            neutralDescription: d.summary,
            originalText: d.original ?? null,
            originalConsent: d.consent ?? null,
            contactPublicConsent: consent,
            vehicle: d.vehicle ?? null,
            plateNormalized: d.plate ?? null,
            mediaApproved: Boolean(d.image),
            approvedAt: status === 'approved' ? createdAt : null,
            approvedBy: status === 'approved' ? 'demo' : null,
            resolvedAt: status === 'resolved' ? new Date(createdAt.getTime() + 24 * 3_600_000) : null,
            createdAt,
            updatedAt: createdAt,
          })
          .returning();
        if (d.image) {
          const key = newMediaKey('image/jpeg');
          await storage.put(key, await exampleImage(d.address.split(',')[0]!), 'image/jpeg');
          written.push(key);
          await tx.insert(reportMedia).values({ reportId: report!.id, kind: 'image', originalKey: key, createdAt });
          withImage.push(report!.id);
        }
      }
    });
  } catch (err) {
    // Rollback de la base: los archivos ya escritos no tendrían fila que los nombre, se borran acá.
    await deleteMediaFiles(written);
    throw err;
  }

  // El derivado con marca de agua se genera en línea (no por la cola), así /media/<clave> ya lo sirve.
  for (const id of withImage) await deriveReportMedia(id);
  return { reports: rowsToSeed.length, images: withImage.length };
}
