import Link from 'next/link';

export default function AdminNotFound() {
  return (
    <main style={{ padding: '2rem 1rem' }}>
      <h1 style={{ fontWeight: 800, fontSize: '1.4rem' }}>No encontramos esa página</h1>
      <p style={{ margin: '0.5rem 0 1rem' }}>El reporte no existe o la dirección está mal.</p>
      <Link href="/admin" style={{ fontWeight: 700, textDecoration: 'underline' }}>
        Volver al panel
      </Link>
    </main>
  );
}
