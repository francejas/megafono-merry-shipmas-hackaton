# Decisiones

## Verificación pendiente: descarga de imágenes por Instagram vía ngrok

Estado: sin verificar (requiere la cuenta de prueba de Instagram y sus credenciales reales).

Instagram descarga las imágenes desde la URL pública (`MEDIA_PUBLIC_BASE_URL`). ngrok gratuito puede mostrar una página de advertencia en lugar de la imagen y Instagram no la podría bajar. Para verificarlo:

1. Levantar la app (`npm run dev`) y ngrok: `ngrok http 3000`. Poner la dirección `https://...ngrok-free.app` en `MEDIA_PUBLIC_BASE_URL` y en `PUBLIC_BASE_URL` del `.env`.
2. Aprobar un reporte con foto desde el panel (genera el derivado con marca de agua) y copiar la clave del derivado (`report_media.derived_key`). Confirmar en el navegador que `https://<ngrok>/media/<clave>` devuelve la imagen directo, sin la página de advertencia.
3. Publicar una imagen de prueba contra la Graph API (con `IG_USER_ID` e `IG_ACCESS_TOKEN` de la cuenta de prueba):

   ```bash
   curl -X POST "https://graph.instagram.com/v27.0/$IG_USER_ID/media" \
     -H "Authorization: Bearer $IG_ACCESS_TOKEN" -H "Content-Type: application/json" \
     -d '{"image_url":"https://<ngrok>/media/<clave>","caption":"prueba"}'
   # -> {"id":"<container-id>"}
   curl "https://graph.instagram.com/v27.0/<container-id>?fields=status_code" -H "Authorization: Bearer $IG_ACCESS_TOKEN"
   # esperar FINISHED (si da ERROR, Instagram no pudo bajar la imagen)
   curl -X POST "https://graph.instagram.com/v27.0/$IG_USER_ID/media_publish" \
     -H "Authorization: Bearer $IG_ACCESS_TOKEN" -H "Content-Type: application/json" \
     -d '{"creation_id":"<container-id>"}'
   ```
4. Si el contenedor queda en `ERROR` por la descarga, levantar `cloudflared tunnel --url http://localhost:3000`, poner esa dirección en `MEDIA_PUBLIC_BASE_URL` y repetir el paso 3.
5. Anotar el resultado acá (qué túnel funcionó).

## Verificación pendiente: publicar texto e imagen en el Canal con Baileys

Hace falta el celular real del Canal, así que no se probó en el desarrollo. La librería es `baileys` 7.2.0 (no oficial). Por código, `sendMessage` acepta JIDs `@newsletter` con `{ text }` y con `{ image, caption }`, pero falta confirmarlo contra WhatsApp. Pasos:

1. Levantar el worker (`npm run worker`) con la base en marcha. El socket arranca solo, aunque falte `CHANNEL_JID`.
2. Abrir Ajustes en el panel. Cuando el estado diga "Esperando que escanees el QR", escanearlo desde el celular del Canal (WhatsApp, Dispositivos vinculados, Vincular un dispositivo). El estado pasa a "Conectado".
3. Configurar `CHANNEL_JID` en el `.env` con el JID del Canal de prueba (termina en `@newsletter`) y reiniciar el worker.
4. Aprobar un robo de moto o auto desde el panel y comprobar que el texto con el link aparece en el Canal.
5. Prender "Enviar imágenes al Canal" en Ajustes y aprobar un reporte con foto. Si la imagen sale con el epígrafe, dejarlo prendido. Si no sale, apagarlo: el Canal recibe solo el texto con el link.
6. Anotar acá el resultado.

**Resultado del 2026-12-11.** Se publica en el grupo de avisos de una comunidad de WhatsApp, no en un Canal: `CHANNEL_JID` es un JID `@g.us`, y el código no distingue entre los dos. Para sacarlo, frenar el worker y correr `npm run channel:targets`, que lista los grupos de la cuenta vinculada con el de avisos primero. El texto con el link llegó bien. La imagen no salió porque al aprobar se encolan juntos `derive-media` y `publish-channel`, y el Canal salía antes de que existiera la imagen derivada. Se arregló haciendo que `publish-channel` derive la imagen él mismo (commit `fdee292`). Falta volver a probar la imagen con un reporte nuevo.

## Modo demo: sembrar y reiniciar

- `npm run demo:seed` carga 30 reportes inventados (`src/demo/seed.ts`). Es idempotente: antes borra lo sembrado por una corrida anterior (los contactos `seed-NN` con sus reportes e imágenes), así que correrlo dos veces no duplica.
- `npm run demo:reset` (`src/demo/reset.ts`) borra en una transacción reportes, imágenes, publicaciones, coincidencias, conversaciones, mensajes, contactos y los trabajos de pg-boss, y vuelve a sembrar. Conserva admins, ajustes, `baileys_auth`, suscripciones push, `geocode_cache` y `rateLimit`. Los archivos de imágenes se borran después del commit.
- Los datos son fijos, sin azar. Los contactos sembrados no tienen nombre y solo tienen teléfono los que dieron permiso de contacto público, con un número no asignable (`54922300000NN`): el cruce de patentes nunca le escribe a un contacto sembrado.
- Las imágenes de ejemplo se generan con sharp al sembrar (no hay fotos en el repositorio) y el derivado con marca de agua se genera en línea con `deriveReportMedia`.
- Se agregó `delete(key)` a `MediaStorage` para que el reinicio no deje archivos huérfanos.

## Verificación pendiente: guion de la demo de punta a punta

Estado: sin verificar (requiere las cuentas reales de Meta, el celular del Canal y un celular de vecino). Con la app, el worker (frenalo antes del reinicio) y ngrok en marcha.

El robo sembrado de `AB123CD` no tiene teléfono y entra al cruce de patentes. Por eso hay dos formas de preparar la base, según la toma:

- **Toma completa 1, 2 y 4:** `npm run demo:reset -- --sin-ab123cd` (siembra 29 reportes, sin esa moto). En el paso 1 el vecino carga el robo con la patente `AB123CD`. Así el paso 2 da una sola coincidencia: un push urgente al admin y el aviso a ese vecino.
- **Toma suelta del paso 2 o del paso 4:** `npm run demo:reset` (30 reportes, con la moto sembrada). En el paso 2 sale el push al admin, pero no hay aviso a ningún vecino porque el robo sembrado no tiene teléfono. El paso 4 encuentra el robo sembrado sin necesidad del paso 1.
- No mezcles: si cargás un robo real con `AB123CD` sobre la base con la moto sembrada, hay dos coincidencias exactas. Igual llega un solo push, pero el guion se ve distinto.
- **Push del avistamiento (R31):** un avistamiento, descartado o abandonado con patente no manda push al crearse; lo manda el cruce, uno solo. Con coincidencia exacta es "Coincidencia de patente" y su "Aprobar" aprueba el avistamiento (la alerta que sale al Canal). Sin coincidencia, es el push urgente normal del reporte. Los robos mandan su push al crearse, como antes.

Pasos:

1. **Paso 1, robo de moto.** Desde un celular de vecino mandá un audio y una foto con "me robaron la moto" (con `--sin-ab123cd`, decí la patente `AB123CD`). Esperado: el bot pregunta lo que falta, muestra la ficha, y al confirmar el reporte aparece en el mapa público.
2. **Paso 2, avistamiento y coincidencia.** Desde otro celular escribí "vi la moto AB123CD en Juan B. Justo y Jara". Esperado: hay coincidencia, llega el push urgente al admin y (solo en la toma completa) un aviso al primer vecino. El admin toca "Aprobar" en la notificación: aprueba el avistamiento y la alerta sale al Canal. Después elegí el formato y publicá en Instagram con un click, con la marca de agua.
3. **Paso 4, consulta de patente.** Desde un celular de vecino preguntá "¿está robada AB123CD?". Esperado: el bot responde según el reporte.
4. Anotar acá el resultado y lo que haya que ajustar.

Los pasos 3, 5 y 6 del guion (placa automática, bandeja, Instagram como canal de entrada) son del plan 2.

## Credenciales del Canal en la base (A-4)

- La sesión de WhatsApp del celular del Canal (Baileys) vive en texto plano en la tabla `baileys_auth` (jsonb), y el QR de vinculación en `settings.channelQr` mientras se vincula. Con eso alcanza para tomar la cuenta: cualquier volcado o respaldo de la base se trata como un secreto (no se comparte, no se sube a un repo ni a un chat).
- Para desvincular el celular: borrá las filas de `baileys_auth` (con el worker frenado), o cerrá la sesión desde el celular en *Dispositivos vinculados*. El reinicio del modo demo no toca `baileys_auth`.

## Modelo de IA por defecto: `gemini-3.5-flash-lite` (2026-12-11)

- **Problema:** el plan fijaba `gemini-3.8-flash`, pero en el plan gratis de Google AI Studio ese modelo tiene un tope de **20 pedidos por día** (`GenerateRequestsPerDayPerProjectPerModel-FreeTier`). La primera corrida de `npm run eval:extraction` lo agotó en el caso 7.
- **Resultado de la eval con `gemini-3.5-flash-lite`:** 25/26 en intención + categoría (la meta es ≥ 22/26), con 26/26 en intención.
- **Decisión:** el default de `LLM_MODEL` pasa a ser `gemini-3.5-flash-lite`. Se puede volver a `gemini-3.8-flash` (u otro modelo) poniendo `LLM_MODEL` en `.env`. Ojo: si tu `.env` ya tiene una línea `LLM_MODEL=gemini-3.8-flash`, cambiala o borrala.
- **Ajuste de faltantes:** el modelo liviano pedía "cuándo" aunque el vecino dijera "hace una semana". El prompt ahora aclara que una referencia aproximada cuenta como cuándo. Además, en las categorías de problemas que persisten (`pozo`, `basura`, `luminaria`, `vehiculo_abandonado`) el código nunca pide "cuándo" (`needsWhen` en `src/domain/categories.ts`).

## Pendiente para producción: vecino que cambia de número (BSUID)

- **Qué pasa:** desde el commit `6a9a902` el contacto se identifica por su BSUID (`from_user_id`). Cuando un vecino cambia de número de teléfono, Meta le genera un BSUID nuevo y avisa con un mensaje de tipo `system` que trae el BSUID anterior. Hoy ese aviso se ignora, así que el vecino aparece como un contacto nuevo, sin su historial ni sus reportes anteriores.
- **Decisión (2026-12-11):** para la demo no se hace. Con pocos números de prueba y pocos días, no va a pasar, y si pasa no se rompe nada.
- **Para producción:** al recibir ese `system`, pasar el contacto viejo al BSUID nuevo (mismo contacto, misma conversación). Detalle en la documentación de Meta: https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids
