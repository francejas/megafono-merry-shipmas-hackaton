import Link from 'next/link';
import { Bricolage_Grotesque } from 'next/font/google';
import './public.css';

const font = Bricolage_Grotesque({ variable: '--font-pub', subsets: ['latin'] });

/** Marco común de las páginas públicas: barra de marca y contenido. */
export function PublicShell({ children, wide = false }: { children: React.ReactNode; wide?: boolean }) {
  return (
    <div className={`${font.variable} pub`}>
      <header className="pub-bar">
        <Link href="/" className="pub-brand">
          <span className="beacon" aria-hidden="true" />
          Megáfono
        </Link>
        <span className="pub-tagline">Avisos vecinales de Mar del Plata</span>
      </header>
      <main className={wide ? 'pub-main pub-wide' : 'pub-main'}>{children}</main>
      <footer className="pub-foot">
        Megáfono no es un servicio oficial. Ante una emergencia, llamá al 911. <Link href="/privacidad">Privacidad</Link>
      </footer>
    </div>
  );
}
