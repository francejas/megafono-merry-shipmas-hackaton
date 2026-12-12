import type { Metadata, Viewport } from 'next';
import { Bricolage_Grotesque } from 'next/font/google';
import './admin.css';

const panelFont = Bricolage_Grotesque({ variable: '--font-panel', subsets: ['latin'] });

export const metadata: Metadata = {
  title: 'Megáfono · Panel',
  description: 'Panel de administración de Megáfono',
  manifest: '/manifest.webmanifest',
  robots: { index: false, follow: false },
  appleWebApp: { capable: true, title: 'Megáfono', statusBarStyle: 'black-translucent' },
  icons: { apple: '/icons/icon-192.png' },
};

export const viewport: Viewport = { themeColor: '#0b1f2a', viewportFit: 'cover' };

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return <div className={`${panelFont.variable} panel`}>{children}</div>;
}
