import Link from 'next/link';
import { Bricolage_Grotesque } from 'next/font/google';
import { env } from '@/src/config/env';
import './public.css';

// Bricolage con sus ejes de ancho y tamaño óptico: los títulos van angostos y pesados, como un cartel.
const font = Bricolage_Grotesque({ variable: '--font-pub', subsets: ['latin'], axes: ['wdth', 'opsz'] });

/** Link de WhatsApp al bot, o null si no se configuró el número público. */
export function whatsappLink(): string | null {
  const n = env.PUBLIC_WHATSAPP_NUMBER;
  return n ? `https://wa.me/${n}?text=${encodeURIComponent('Hola')}` : null;
}

/** Marco común de las páginas públicas: barra de marca, contenido y pie. */
export function PublicShell({ children, wide = false }: { children: React.ReactNode; wide?: boolean }) {
  const wa = whatsappLink();
  return (
    <div className={`${font.variable} pub`}>
      <a className="skip" href="#contenido">
        Saltar al contenido
      </a>
      <header className="pub-bar">
        <Link href="/" className="pub-brand" translate="no">
          <span className="beacon" aria-hidden="true" />
          Megáfono
        </Link>
        <span className="pub-tagline">Avisos vecinales de Mar del Plata</span>
        <nav className="pub-nav" aria-label="Secciones">
          <Link href="/#como-funciona" className="pub-nav-link">
            Cómo funciona
          </Link>
          <Link href="/#mapa" className="pub-nav-link">
            Mapa
          </Link>
          {wa && (
            <a href={wa} className="pub-nav-cta" rel="noopener">
              Reportar
            </a>
          )}
        </nav>
      </header>
      <main id="contenido" className={wide ? 'pub-main pub-wide' : 'pub-main'}>
        {children}
      </main>
      <footer className="pub-foot">
        <p>
          Megáfono no es un servicio oficial. Ante una emergencia, llamá al <a href="tel:911">911</a>.
        </p>
        <p className="pub-foot-links">
          <Link href="/privacidad">Privacidad</Link>
          <a href="/admin/login">Entrar como admin</a>
        </p>
      </footer>
    </div>
  );
}
