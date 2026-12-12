import { eq } from 'drizzle-orm';
import { hashPassword } from 'better-auth/crypto';
import { db } from '@/src/db/client';
import { account, user } from '@/src/db/schema';

/** Crea un admin con email y contraseña. No hay registro público: es la única vía. */
export async function createAdmin(emailInput: string, password: string): Promise<{ id: string; email: string }> {
  const email = emailInput.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('El email no es válido');
  if (password.length < 10) throw new Error('La contraseña tiene que tener al menos 10 caracteres');
  const [existing] = await db.select({ id: user.id }).from(user).where(eq(user.email, email));
  if (existing) throw new Error(`Ya existe un usuario con el email ${email}`);

  const id = crypto.randomUUID();
  const passwordHash = await hashPassword(password);
  await db.transaction(async (tx) => {
    await tx.insert(user).values({ id, email, name: email.split('@')[0]!, emailVerified: true });
    await tx.insert(account).values({
      id: crypto.randomUUID(),
      userId: id,
      accountId: id,
      providerId: 'credential',
      password: passwordHash,
    });
  });
  return { id, email };
}
