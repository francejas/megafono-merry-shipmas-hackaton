// Crea un admin del panel. Uso: npm run admin:create -- <email> <contraseña>
import { createAdmin } from '@/src/auth/create-admin';
import { pool } from '@/src/db/client';

const [email, password] = process.argv.slice(2);
if (!email || !password) {
  console.error('Uso: npm run admin:create -- <email> <contraseña (mínimo 10 caracteres)>');
  process.exit(1);
}
try {
  const admin = await createAdmin(email, password);
  console.log(`Admin creado: ${admin.email}`);
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await pool.end();
}
