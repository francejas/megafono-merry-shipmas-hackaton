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
          Alertas MDP <span className="pub-demo">· Demo</span>
        </Link>
      </header>
      <main className={wide ? 'pub-main pub-wide' : 'pub-main'}>{children}</main>
      <footer className="pub-foot">
        Avisos de vecinos de Mar del Plata. Demo sin valor oficial. <Link href="/privacidad">Privacidad</Link>
      </footer>
    </div>
  );
}
