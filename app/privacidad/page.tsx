import type { Metadata } from 'next';
import Link from 'next/link';
import { PublicShell } from '@/app/public-shell';

// Meta pide esta página (URL de política de privacidad) para publicar la app de WhatsApp en modo Live.
// La sección #borrar-datos sirve también como "instrucciones para eliminar datos".
const CONTACT_EMAIL = 'francejas98@gmail.com';
const UPDATED = { iso: '2026-12-12', label: '12 de diciembre de 2026' };

export const metadata: Metadata = {
  title: 'Privacidad · Megáfono',
  description: 'Qué datos guarda Megáfono, para qué los usa y cómo pedir que se borren.',
};

export default function Privacidad() {
  return (
    <PublicShell>
      <article className="rep legal">
        <div className="rep-eyebrow">
          <span>
            Actualizada el <time dateTime={UPDATED.iso}>{UPDATED.label}</time>
          </span>
        </div>
        <h1>Política de privacidad</h1>
        <p className="rep-summary">
          Megáfono es un bot de WhatsApp que convierte los mensajes de los vecinos de Mar del Plata en avisos sobre un
          mapa. Acá está qué datos guarda, para qué los usa y cómo pedir que los borremos.
        </p>

        <section aria-labelledby="datos">
          <h2 id="datos">Qué datos guardamos</h2>
          <ul>
            <li>Tu número de WhatsApp y el nombre de tu perfil.</li>
            <li>Lo que le mandás al bot: textos, audios, fotos, videos y ubicaciones.</li>
            <li>
              Los reportes que salen de esos mensajes: tipo de aviso, resumen, zona, fecha y, si es un vehículo, la patente.
            </li>
          </ul>
        </section>

        <section aria-labelledby="uso">
          <h2 id="uso">Para qué los usamos</h2>
          <ul>
            <li>Armar tu reporte y contestarte por WhatsApp.</li>
            <li>Mostrar el aviso en el mapa y, si un administrador lo aprueba, en el grupo de avisos de WhatsApp.</li>
            <li>Avisarte si alguien ve el vehículo que te robaron.</li>
          </ul>
          <p>No vendemos tus datos ni los usamos para publicidad.</p>
        </section>

        <section aria-labelledby="publico">
          <h2 id="publico">Qué se ve en público</h2>
          <p>
            En público sos anónimo. El mapa muestra el resumen, la zona y la fecha. Las fotos, los videos y tu mensaje
            original salen solo después de que un administrador los aprueba. Tu número no se publica, salvo que vos pidas
            que aparezca como contacto en un aviso de patente, objeto o mascota.
          </p>
        </section>

        <section aria-labelledby="terceros">
          <h2 id="terceros">Servicios que reciben datos</h2>
          <ul>
            <li>Meta (WhatsApp): lleva los mensajes y publica los avisos aprobados.</li>
            <li>Google Gemini: lee los mensajes y transcribe los audios para armar el resumen.</li>
            <li>Google Maps y OpenStreetMap: reciben solo la dirección, para ubicarla en el mapa.</li>
            <li>Vercel y Neon: alojan la web, las fotos y la base de datos.</li>
          </ul>
        </section>

        <section aria-labelledby="plazo">
          <h2 id="plazo">Cuánto tiempo los guardamos</h2>
          <p>Mientras Megáfono siga funcionando, o hasta que nos pidas que los borremos.</p>
        </section>

        <section aria-labelledby="borrar-datos">
          <h2 id="borrar-datos">Cómo ver, corregir o borrar tus datos</h2>
          <p>
            Escribí a <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> con tu número de WhatsApp y qué querés hacer.
            Si pedís el borrado, eliminamos tu número, tus mensajes y tus reportes.
          </p>
          <p>
            Es tu derecho según la Ley 25.326 de Protección de Datos Personales. Si no te respondemos, podés reclamar ante
            la Agencia de Acceso a la Información Pública.
          </p>
        </section>

        <Link className="rep-back" href="/">
          Ver el mapa
        </Link>
      </article>
    </PublicShell>
  );
}
