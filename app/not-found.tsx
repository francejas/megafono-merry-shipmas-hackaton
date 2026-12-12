import Link from 'next/link';
import { PublicShell } from '@/app/public-shell';

/** 404 de cualquier dirección que no existe. El de un reporte puntual está en app/r/[id]/not-found.tsx. */
export default function NotFound() {
  return (
    <PublicShell>
      <div className="rep">
        <h1>Esta página no existe</h1>
        <p className="rep-summary">Puede que el link esté mal escrito. Los avisos de los vecinos están en el mapa.</p>
        <Link className="rep-back" href="/">
          Ver el mapa
        </Link>
      </div>
    </PublicShell>
  );
}
