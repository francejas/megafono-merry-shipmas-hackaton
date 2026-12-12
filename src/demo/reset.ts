import { isNotNull, sql } from 'drizzle-orm';
import { db } from '@/src/db/client';
import { contacts, conversations, messages, plateMatches, publications, reportMedia, reports } from '@/src/db/schema';
import { deleteMediaFiles } from '@/src/demo/files';
import { seedDemo, type SeedOptions } from '@/src/demo/seed';

export type ResetSummary = {
  deleted: {
    reports: number;
    media: number;
    publications: number;
    matches: number;
    conversations: number;
    messages: number;
    contacts: number;
    jobs: number;
  };
  seeded: { reports: number; images: number };
};

/**
 * Deja la base lista para una toma nueva: borra reportes, imágenes, publicaciones, coincidencias,
 * conversaciones, mensajes, contactos y los trabajos de pg-boss, y vuelve a sembrar.
 * No toca admins (user, session, account, verification), suscripciones push, ajustes,
 * baileys_auth, geocode_cache ni rateLimit.
 * Conviene frenar el worker antes: una media que confirme justo durante el reset podría quedar sin borrar.
 */
export async function resetDemo(opts: SeedOptions = {}): Promise<ResetSummary> {
  const keys = new Set<string>();
  const deleted = await db.transaction(async (tx) => {
    const media = await tx.select({ o: reportMedia.originalKey, d: reportMedia.derivedKey }).from(reportMedia);
    for (const m of media) {
      keys.add(m.o);
      if (m.d) keys.add(m.d);
    }
    // También la media de los mensajes (audios y fotos de borradores que nunca fueron reporte).
    const msgMedia = await tx.select({ k: messages.mediaKey }).from(messages).where(isNotNull(messages.mediaKey));
    for (const m of msgMedia) keys.add(m.k!);

    // Orden de FK: primero lo que cuelga de reportes y conversaciones.
    const matches = await tx.delete(plateMatches).returning({ id: plateMatches.id });
    const pubs = await tx.delete(publications).returning({ id: publications.id });
    const mediaRows = await tx.delete(reportMedia).returning({ id: reportMedia.id });
    const reps = await tx.delete(reports).returning({ id: reports.id });
    const msgs = await tx.delete(messages).returning({ id: messages.id });
    const convs = await tx.delete(conversations).returning({ id: conversations.id });
    const cts = await tx.delete(contacts).returning({ id: contacts.id });

    // Cola de pg-boss: solo los trabajos, sin tocar el schema (la tabla puede no existir si nunca corrió).
    // Quedan desactualizados los contadores cacheados de pgboss.queue (queued_count, active_count...) hasta
    // la próxima pasada del monitor de pg-boss; deleteAllJobs() los pone en cero pero corre fuera de esta
    // transacción. La app no lee esos contadores, así que es solo cosmético.
    let jobs = 0;
    const exists = await tx.execute(sql`select to_regclass('pgboss.job') is not null as present`);
    if (exists.rows[0]?.present) {
      const res = await tx.execute(sql`delete from pgboss.job`);
      jobs = res.rowCount ?? 0;
    }

    return {
      reports: reps.length,
      media: mediaRows.length,
      publications: pubs.length,
      matches: matches.length,
      conversations: convs.length,
      messages: msgs.length,
      contacts: cts.length,
      jobs,
    };
  });

  // Los archivos se borran después del commit: si falla algo, la base no queda sin sus filas.
  // Un archivo que no se pueda borrar se loguea y no corta el reseed.
  await deleteMediaFiles(keys);

  const seeded = await seedDemo(opts);
  return { deleted, seeded };
}
