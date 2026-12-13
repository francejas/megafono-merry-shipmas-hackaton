import { eq, inArray, ne, sql } from 'drizzle-orm';
import { BufferJSON, initAuthCreds, proto, type AuthenticationCreds, type AuthenticationState, type SignalDataTypeMap } from 'baileys';
import { db } from '@/src/db/client';
import { AuthStoreError } from '@/src/publish/channel/safe-error';
import { baileysAuth } from '@/src/db/schema';

/*
 * Equivalente a `useMultiFileAuthState` de Baileys, pero sobre la tabla `baileys_auth` (key/value jsonb).
 * `creds` va en la fila 'creds'; cada clave de Signal en `${tipo}-${id}`. Los Buffer se serializan con el
 * `BufferJSON` de Baileys (replacer/reviver): sin eso se rompen al pasar por JSON. Nada de esto se loguea.
 */

const CREDS_KEY = 'creds';

/** Relanza sin `cause`: el error de Drizzle lleva SQL y params (credenciales) en su mensaje. */
function guard(what: string, err: unknown): never {
  throw new AuthStoreError(what, err);
}

const toStored = (v: unknown): unknown => JSON.parse(JSON.stringify(v, BufferJSON.replacer));
const fromStored = <T>(v: unknown): T => JSON.parse(JSON.stringify(v), BufferJSON.reviver) as T;

export async function loadPostgresAuthState(): Promise<{
  state: AuthenticationState;
  saveCreds: () => Promise<void>;
}> {
  const [credsRow] = await db
    .select()
    .from(baileysAuth)
    .where(eq(baileysAuth.key, CREDS_KEY))
    .catch((e) => guard('la lectura de credenciales', e));
  const creds: AuthenticationCreds = credsRow ? fromStored<AuthenticationCreds>(credsRow.value) : initAuthCreds();

  return {
    state: {
      creds,
      keys: {
        async get<T extends keyof SignalDataTypeMap>(type: T, ids: string[]) {
          const out: { [id: string]: SignalDataTypeMap[T] } = {};
          if (ids.length === 0) return out;
          const rows = await db
            .select()
            .from(baileysAuth)
            .where(inArray(baileysAuth.key, ids.map((id) => `${type}-${id}`)))
            .catch((e) => guard('la lectura de claves', e));
          for (const row of rows) {
            let value = fromStored<unknown>(row.value);
            if (type === 'app-state-sync-key' && value) {
              value = proto.Message.AppStateSyncKeyData.fromObject(value as object);
            }
            out[row.key.slice(type.length + 1)] = value as SignalDataTypeMap[T];
          }
          return out;
        },
        async set(data) {
          const writes: { key: string; value: unknown }[] = [];
          const deletes: string[] = [];
          for (const type of Object.keys(data) as (keyof SignalDataTypeMap)[]) {
            for (const [id, value] of Object.entries(data[type] ?? {})) {
              if (value) writes.push({ key: `${type}-${id}`, value: toStored(value) });
              else deletes.push(`${type}-${id}`);
            }
          }
          if (writes.length === 0 && deletes.length === 0) return;
          await db
            .transaction(async (tx) => {
            for (let i = 0; i < writes.length; i += 500) {
              await tx
                .insert(baileysAuth)
                .values(writes.slice(i, i + 500))
                .onConflictDoUpdate({
                  target: baileysAuth.key,
                  set: { value: sql`excluded.value`, updatedAt: new Date() },
                });
            }
            if (deletes.length) await tx.delete(baileysAuth).where(inArray(baileysAuth.key, deletes));
          })
            .catch((e) => guard('la escritura de claves', e));
        },
        async clear() {
          await db
            .delete(baileysAuth)
            .where(ne(baileysAuth.key, CREDS_KEY))
            .catch((e) => guard('el borrado de claves', e));
        },
      },
    },
    async saveCreds() {
      const value = toStored(creds);
      await db
        .insert(baileysAuth)
        .values({ key: CREDS_KEY, value })
        .onConflictDoUpdate({ target: baileysAuth.key, set: { value, updatedAt: new Date() } })
        .catch((e) => guard('la escritura de credenciales', e));
    },
  };
}

/** Borra credenciales y claves (cuando WhatsApp cierra la sesión): el próximo arranque pide un QR nuevo. */
export async function clearPostgresAuthState(): Promise<void> {
  await db.delete(baileysAuth).catch((e) => guard('el borrado de la sesión', e));
}
