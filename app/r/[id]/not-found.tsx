import Link from 'next/link';
import { PublicShell } from '@/app/public-shell';

/** Lo que ve un vecino cuando el reporte no existe o no es público (notFound() en app/r/[id]/page.tsx). */
export default function ReportNotFound() {
  return (
    <PublicShell>
      <div className="rep">
        <h1>Este reporte no está disponible</h1>
        <p className="rep-summary">
          Puede que el link esté mal escrito o que el aviso ya no se muestre.
        </p>
        <Link className="rep-back" href="/">
          Ver el mapa
        </Link>
      </div>
    </PublicShell>
  );
}
