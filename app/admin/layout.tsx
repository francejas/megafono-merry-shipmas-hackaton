import type { Metadata, Viewport } from 'next';
import { Bricolage_Grotesque } from 'next/font/google';
import './admin.css';

const panelFont = Bricolage_Grotesque({ variable: '--font-panel', subsets: ['latin'] });

export const metadata: Metadata = {
  title: 'Alertas MDP · Demo',
  description: 'Panel de administración de Alertas MDP',
  manifest: '/manifest.webmanifest',
  robots: { index: false, follow: false },
  appleWebApp: { capable: true, title: 'Alertas MDP', statusBarStyle: 'black-translucent' },
  icons: { apple: '/icons/icon-192.png' },
};

export const viewport: Viewport = { themeColor: '#0b1f2a', viewportFit: 'cover' };

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return <div className={`${panelFont.variable} panel`}>{children}</div>;
}
