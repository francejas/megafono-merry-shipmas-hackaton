# Megáfono

Avisos vecinales de Mar del Plata. Un bot de WhatsApp convierte los mensajes de los vecinos (texto, audio, fotos) en reportes sobre un mapa público: robos, pozos, basura, luminarias, mascotas perdidas y más. Incluye:

- un mapa público con la página de cada reporte;
- un panel de administración (bandeja, aprobación, publicación y ajustes);
- el cruce de patentes entre robos y avistamientos, con aviso push al admin;
- la publicación de avisos en el grupo de avisos de WhatsApp, con marca de agua.

En producción: https://megafono-mdp.vercel.app (ver [Producción](#producción)).

## Requisitos

- Node 24 o más nuevo y npm.
- Docker (para Postgres 17).
- ngrok, para que Meta llegue al webhook en desarrollo.

## Levantar todo

1. Base de datos:

   ```bash
   docker compose up -d
   ```

   Crea las bases `alertas` (desarrollo) y `alertas_test` (tests).

2. Dependencias y variables de entorno:

   ```bash
   npm install
   cp .env.example .env
   ```

   Completá `.env` con tus claves de prueba (Meta, Instagram, Gemini, Google Maps, VAPID, secreto de sesión). En desarrollo todas son opcionales y cada función que necesita una te avisa cuál falta. `src/config/env.ts` tiene la lista completa. No subas `.env` al repositorio.

3. Migraciones y primer admin:

   ```bash
   npm run db:migrate
   npm run admin:create -- <email> <contraseña de al menos 10 caracteres>
   ```

4. La app y el worker, cada uno en su terminal:

   ```bash
   npm run dev      # app en el puerto 3000: mapa público en /, panel en /admin, webhooks en /api/webhooks
   npm run worker   # cola de trabajos (IA, imágenes, publicaciones, push) y el socket del Canal
   ```

   Mientras `PUBLIC_BASE_URL` sea `http://localhost:3000`, el mapa está en `http://localhost:3000/` y el panel en `http://localhost:3000/admin`.

5. Túnel público con el dominio de desarrollo de ngrok:

   ```bash
   ngrok http --url=<tu-dominio>.ngrok-free.app 3000
   ```

   Poné esa dirección `https://...` en `PUBLIC_BASE_URL` y en `MEDIA_PUBLIC_BASE_URL` del `.env`, y reiniciá `dev` y `worker`.

   Desde ese momento abrí el panel solo en `https://<tu-dominio>.ngrok-free.app/admin` (y el mapa en `https://<tu-dominio>.ngrok-free.app/`), no en `localhost`. `PUBLIC_BASE_URL` tiene que coincidir exactamente con la dirección del navegador (esquema, dominio y puerto): el inicio de sesión y cada acción del panel (aprobar, ocultar, publicar) comparan el origen del navegador con esa variable, y si no coincide responden `403`.

## Configurar el webhook en Meta

En Meta for Developers, dentro de tu app, producto WhatsApp, Configuración de la API, Webhook:

- **URL de devolución de llamada:** `https://<tu-dominio>.ngrok-free.app/api/webhooks/whatsapp`
- **Token de verificación:** el mismo valor que pusiste en `WA_VERIFY_TOKEN` del `.env`.
- **Campos a suscribir:** `messages`.

Meta firma cada llamada con el secreto de la app: `META_APP_SECRET` tiene que coincidir con el de tu app o el webhook rechaza los mensajes. Agregá los números destinatarios de prueba en la misma pantalla.

Sin estos dos pasos el webhook de prueba del dashboard llega, pero los mensajes reales no:

- **App publicada (modo Live):** en modo desarrollo Meta no manda los mensajes reales. Para publicarla pide una URL de política de privacidad: usá `https://<tu-dominio>/privacidad`, y `https://<tu-dominio>/privacidad#borrar-datos` como instrucciones para eliminar datos.
- **Cuenta suscripta a la app:** la cuenta de WhatsApp de prueba viene suscripta solo a una app interna de Meta. Hay que suscribir la tuya (`POST /<id de la cuenta>/subscribed_apps`, o el MCP `meta-whatsapp` con `whatsapp_biz_subscribe_webhook`).

Para `WA_ACCESS_TOKEN` usá un token de usuario del sistema (Configuración del negocio, Usuarios del sistema): el token temporal de la pantalla de la API vence en horas.

## Producción

Todo en planes gratis:

- **Web** (mapa, panel y webhook de WhatsApp): Vercel Hobby, proyecto `megafono-mdp`, funciones en São Paulo (`gru1`, fijado en `vercel.json`). Cada push a `main` deploya.
- **Base de datos:** Neon Free desde el Marketplace de Vercel, región São Paulo. La integración carga `DATABASE_URL` (con pooler, la usan las consultas de la web) y `DATABASE_URL_UNPOOLED` (directa, la usan pg-boss, LISTEN/NOTIFY y las migraciones). Arranca vacía: migraciones sí, `demo:seed` no.
- **Imágenes:** Vercel Blob, store privado conectado al proyecto. Con `BLOB_READ_WRITE_TOKEN` o `BLOB_STORE_ID` en el entorno, la media va a Blob en lugar de `MEDIA_DIR` (`src/media/storage-instance.ts`). Nada queda público: las fotos salen solo por `/media/<clave>` (derivados aprobados) y `/api/admin/media/<clave>` (admins).
- **Worker** (cola de trabajos y socket del grupo de avisos): corre en tu PC contra Neon, sin túnel. Los trabajos esperan en la base mientras la PC está apagada.

### Variables de entorno en Vercel (Production)

Las cargás vos en Settings, Environment Variables. Neon y Blob cargan las suyas solas al conectarlos.

- `PUBLIC_BASE_URL=https://megafono-mdp.vercel.app`: exacta, sin barra final. El login y las acciones del panel comparan el origen del navegador con este valor.
- `META_APP_SECRET`, `WA_VERIFY_TOKEN`, `WA_PHONE_NUMBER_ID`, `WA_ACCESS_TOKEN`, `GEMINI_API_KEY`, `GOOGLE_MAPS_KEY`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` y `BETTER_AUTH_SECRET` (uno nuevo, distinto del de desarrollo). En producción son obligatorias: si falta una, la web no arranca y el error dice cuál. Las claves VAPID (avisos push del panel) se generan con `npx web-push generate-vapid-keys`; `VAPID_SUBJECT` es un `mailto:` de contacto.
- Opcionales: `CHANNEL_JID` (sin ella, la publicación al grupo de avisos queda apagada), `IG_USER_ID` e `IG_ACCESS_TOKEN` (Instagram, apagado por ahora).

### Worker en la PC contra producción

Los scripts `*:prod` leen solo `.env.produccion` (está en `.gitignore`), nunca tu `.env` de desarrollo. Armalo así:

1. Bajá lo que Vercel deja leer (Neon, Blob y `PUBLIC_BASE_URL`), con la CLI vinculada (`vercel link --project megafono-mdp`):

   ```bash
   vercel env pull .env.produccion --environment production
   ```

2. Las variables marcadas como "Secret" en Vercel no se bajan: agregalas a mano al final del archivo, con los mismos valores que cargaste en Vercel (`GEMINI_API_KEY`, `GOOGLE_MAPS_KEY`, `WA_PHONE_NUMBER_ID`, `WA_ACCESS_TOKEN`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` y, cuando exista el grupo, `CHANNEL_JID`).

No uses `vercel env run` para el worker: completa las variables sensibles con tu `.env` local y le da prioridad, así que `DATABASE_URL` terminaría apuntando a tu base de desarrollo.

```bash
npm run db:migrate:prod                               # crea las tablas en Neon (después de cada migración nueva)
npm run admin:create:prod -- <email> <contraseña>     # un admin por persona; mínimo 10 caracteres
npm run worker:prod                                   # dejalo corriendo
```

La sesión de WhatsApp del grupo de avisos vive en la tabla `baileys_auth`: en una base nueva se escanea el QR otra vez desde Ajustes, en el panel. La comunidad y su grupo de avisos se crean desde ese mismo celular vinculado, que tiene que ser admin del grupo para publicar. Con el grupo creado, `npm run channel:targets:prod` lista los JID: cargá el del grupo de avisos como `CHANNEL_JID` en Vercel y en `.env.produccion`, redeployá y reiniciá el worker.

Neon Free da 100 horas de cómputo por mes. Con el worker prendido todo el día, la base no se suspende y gasta unas 6 horas por día a 0,25 CU: alcanza para dos semanas. Dejá el tamaño máximo de cómputo de Neon en 0,25 CU.

### Webhook de Meta en producción

- **URL de devolución de llamada:** `https://megafono-mdp.vercel.app/api/webhooks/whatsapp`
- **Token de verificación:** el `WA_VERIFY_TOKEN` cargado en Vercel.
- Por ahora sigue el número de prueba de Meta: solo le contesta a los números destinatarios registrados (hasta 5).

## Cuentas que tenés que preparar (todas gratis)

1. Una cuenta de Meta for Developers, una app de Meta con el producto WhatsApp (número de prueba) e Instagram, y los números destinatarios registrados.
2. Una cuenta de Instagram Profesional de prueba, con nombre neutro.
3. El chip prepago en un celular aparte con WhatsApp, y un Canal de prueba creado.
4. Una API key de Google AI Studio (Gemini) y la clave demo de Google Maps.
5. Una cuenta de ngrok con su dominio de desarrollo.
6. El repositorio privado en GitHub.

## Datos de ejemplo (solo desarrollo)

Dos comandos cargan reportes inventados en la base local para probar y grabar. No se corren en producción:

```bash
npm run demo:seed    # carga 30 reportes inventados en barrios de Mar del Plata
npm run demo:reset   # borra todo lo de los vecinos y vuelve a sembrar
```

Los dos aceptan `--sin-ab123cd` (por ejemplo `npm run demo:reset -- --sin-ab123cd`), que siembra 29 reportes: todo menos el robo de la moto `AB123CD`.

- **Toma completa del guion (pasos 1, 2 y 4):** reiniciá con `--sin-ab123cd`. En el paso 1 el vecino carga el robo con la patente `AB123CD`, y en el paso 2 llega un solo push, "Coincidencia de patente", y el aviso a ese vecino. El "Aprobar" de ese push aprueba el avistamiento, que es la alerta que sale al Canal.
- **Toma suelta del paso 2 o del paso 4:** reiniciá sin el flag. El robo sembrado ya está; en el paso 2 sale el push al admin pero no hay aviso a un vecino, porque el robo sembrado no tiene teléfono.

- **Qué siembra:** 30 reportes (29 con `--sin-ab123cd`) con las 11 categorías, varios robos de vehículo con patente (entre ellos una moto con `AB123CD`, que el guion cruza), algunos aprobados con imagen de ejemplo y otros resueltos. Las fechas son de los últimos 30 días, relativas al momento de sembrar.
- **Idempotencia:** `demo:seed` primero reemplaza lo que sembró antes. Correrlo dos veces deja 30 reportes, no 60.
- **Qué borra el reinicio:** reportes y sus imágenes, publicaciones, coincidencias de patentes, conversaciones, mensajes, contactos y los trabajos de la cola.
- **Qué conserva:** admins y sesiones, suscripciones push, ajustes, la sesión de WhatsApp del Canal (`baileys_auth`), la caché de geocodificación y los límites de tasa.
- Los contactos sembrados no tienen nombre. Solo los que dieron permiso de contacto público (patente, objeto, mascota) tienen un teléfono que no se puede asignar, así que el cruce de patentes nunca le escribe a un número sembrado.
- Apuntan a la base de `DATABASE_URL`. Frená `npm run worker` antes de reiniciar para que no procese trabajos viejos a mitad de camino.

## Tests

```bash
npm run check      # typegen, tsc y tests unitarios
npm run test:int   # tests de integración contra la base alertas_test
```

Los de integración crean `alertas_test` si falta, aplican las migraciones y vacían las tablas entre tests. No tocan la base `alertas`.

## Más documentación

- [`docs/decisiones.md`](docs/decisiones.md): decisiones y verificaciones manuales pendientes (Instagram, Canal, guion de la demo).
- [`docs/meta-templates.md`](docs/meta-templates.md): plantillas de mensajes de WhatsApp para Meta.
