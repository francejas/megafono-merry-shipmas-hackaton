import { Suspense } from 'react';
import { connection } from 'next/server';
import { PublicShell, whatsappLink } from '@/app/public-shell';
import { CATEGORIES, goesToChannel, type Category } from '@/src/domain/categories';
import { categoryLabel } from '@/src/domain/texts';
import { listPublicEntries } from '@/src/reports/public';
import { CATEGORY_TONE, GLYPH, TONE_COLOR, type Tone } from './category-style';
import { ChatDemo } from './chat-demo';
import { ReportsMap } from './map-loader';
import type { MapPin } from './map';

async function MapData() {
  await connection();
  const entries = await listPublicEntries();
  const pins: MapPin[] = entries.map(({ report: r, createdAt }) => ({
    id: r.id,
    category: r.category,
    subtype: r.subtype,
    lat: r.lat!,
    lng: r.lng!,
    summary: r.summary,
    resolved: r.resolved,
    createdAt,
  }));
  return <ReportsMap pins={pins} embedded />;
}

const STEPS = [
  {
    title: 'Contalo',
    text: 'Escribile a Megáfono por WhatsApp como le contarías a un vecino. Sirve texto, audio, fotos o tu ubicación.',
  },
  {
    title: 'Confirmalo',
    text: 'El bot arma el reporte: qué pasó, dónde y cuándo. Vos lo revisás con un botón y decidís qué se publica.',
  },
  {
    title: 'Avisá al barrio',
    text: 'El reporte aparece en el mapa. Si es urgente, sale además al grupo de avisos de WhatsApp.',
  },
];

const FEATURES: { title: string; text: string; snippet: string }[] = [
  {
    title: 'Entiende cómo hablás',
    text: 'No hay formularios. La IA (Gemini) saca la categoría, la dirección y un resumen de un mensaje suelto o de un audio, y pregunta solo lo que falta.',
    snippet: 'Contame dónde fue.',
  },
  {
    title: 'Nada se publica sin tu OK',
    text: 'Antes de publicar te muestra lo que entendió. Después pregunta, de a una cosa, si se puede mostrar tu mensaje, tu nombre o tu WhatsApp.',
    snippet: 'Sí, sin mi nombre',
  },
  {
    title: 'Un mapa de toda la ciudad',
    text: 'Cada reporte queda en el mapa con su propia página para compartir. Filtrás por tipo y por fecha, sin registrarte.',
    snippet: 'Últimas 24 h',
  },
  {
    title: 'Alertas al grupo de avisos',
    text: 'Robos de moto o auto, mascotas, vehículos robados vistos o descartados y actividad sospechosa salen al grupo de WhatsApp del barrio.',
    snippet: 'No intervengas. Llamá al 911.',
  },
  {
    title: 'Consulta y cruce de patentes',
    text: 'Preguntale al bot por una patente y te dice si hay un reporte activo. Si alguien ve tu vehículo robado, te avisa.',
    snippet: 'AB123CD',
  },
  {
    title: 'Pensado para emergencias reales',
    text: 'Si lo que contás está pasando ahora, primero te manda al 911. Si te robaron, te deja el link para hacer la denuncia formal.',
    snippet: 'Llamá al 911 ya.',
  },
];

const TONES: { tone: Tone; title: string }[] = [
  { tone: 'seguridad', title: 'Seguridad' },
  { tone: 'ciudad', title: 'La ciudad' },
  { tone: 'vecinos', title: 'Entre vecinos' },
];

const BACKSTAGE = [
  'Un equipo de admins revisa cada foto antes de mostrarla y le pone marca de agua.',
  'Lo urgente les llega como notificación al instante, con un panel para moderar y responder.',
  'Cada vecino puede mandar hasta 5 reportes por día, para que el mapa no se llene de ruido.',
];

// La leyenda muestra "Robo" una sola vez: solo moto y auto salen al grupo.
function legendLabel(c: Category) {
  return c === 'robo' ? 'Robo' : categoryLabel(c);
}
const toGroup = (c: Category) => (c === 'robo' ? goesToChannel(c, 'moto') : goesToChannel(c));

export default function HomePage() {
  const wa = whatsappLink();
  return (
    <PublicShell wide>
      <section className="hero" aria-labelledby="hero-title">
        <div className="hero-copy">
          <p className="eyebrow">Por WhatsApp, sin apps ni registro</p>
          <h1 id="hero-title" className="display hero-title">
            Lo que ves en tu cuadra, <em>que lo sepa el barrio.</em>
          </h1>
          <p className="hero-lede">
            Mandale a Megáfono un mensaje, un audio o una foto. Entiende qué pasó y dónde, te pide confirmación y lo
            pone en el mapa de Mar del Plata.
          </p>
          <div className="hero-actions">
            {wa && (
              <a className="btn btn-primary" href={wa} rel="noopener">
                Reportar por WhatsApp
              </a>
            )}
            <a className={wa ? 'btn btn-ghost' : 'btn btn-primary'} href="#mapa">
              Ver el mapa
            </a>
          </div>
        </div>
        <ChatDemo />
      </section>

      <section id="como-funciona" className="band" aria-labelledby="steps-title">
        <h2 id="steps-title" className="display section-title">
          Cómo funciona
        </h2>
        <ol className="steps">
          {STEPS.map((s, i) => (
            <li key={s.title} className="step">
              <span className="step-n" aria-hidden="true">
                {i + 1}
              </span>
              <h3>{s.title}</h3>
              <p>{s.text}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="band band-white" aria-labelledby="features-title">
        <h2 id="features-title" className="display section-title">
          Qué hace Megáfono
        </h2>
        <ul className="features">
          {FEATURES.map((f) => (
            <li key={f.title} className="feature">
              <h3>{f.title}</h3>
              <p>{f.text}</p>
              <span className="snippet">{f.snippet}</span>
            </li>
          ))}
        </ul>
      </section>

      <section id="mapa" className="band band-map" aria-labelledby="map-title">
        <div className="map-intro">
          <div>
            <h2 id="map-title" className="display section-title">
              El mapa, en vivo
            </h2>
            <p>Reportes de los vecinos. Tocá un pin para ver el detalle; los grises ya se resolvieron.</p>
          </div>
          <div className="legend" role="group" aria-label="Qué se puede reportar">
            {TONES.map(({ tone, title }) => (
              <div key={tone} className="legend-group">
                <h3>{title}</h3>
                <ul>
                  {CATEGORIES.filter((c) => CATEGORY_TONE[c] === tone).map((c) => (
                    <li key={c}>
                      <span className="dot" style={{ '--pin': TONE_COLOR[tone] } as React.CSSProperties} aria-hidden="true">
                        {GLYPH[c]}
                      </span>
                      {legendLabel(c)}
                      {toGroup(c) && (
                        <span className="to-group" title="También sale al grupo de avisos">
                          <span className="sr-only">(también sale al grupo de avisos)</span>
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            <p className="legend-note">
              <span className="to-group" aria-hidden="true" /> También sale al grupo de avisos de WhatsApp (robos:
              solo moto y auto).
            </p>
          </div>
        </div>
        <div className="map-frame">
          <Suspense fallback={<div className="map-loading">Cargando mapa…</div>}>
            <MapData />
          </Suspense>
        </div>
      </section>

      <section className="band band-dark" aria-labelledby="backstage-title">
        <h2 id="backstage-title" className="display section-title">
          Detrás de escena
        </h2>
        <ul className="backstage">
          {BACKSTAGE.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      </section>
    </PublicShell>
  );
}
