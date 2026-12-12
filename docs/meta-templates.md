# Plantillas de WhatsApp (Meta)

Las plantillas se cargan en WhatsApp Manager (a mano o con el MCP `meta-whatsapp`) y Meta las revisa antes de que se puedan usar.

`vehiculo_visto` se creó el 2026-12-11 con el MCP en la cuenta de prueba (Test Messaging Account, `1891927155592540`), template id `1450966867118009`. Quedó en revisión como Utilidad.

## `vehiculo_visto`

- **Nombre:** `vehiculo_visto`
- **Categoría:** Utilidad (Utility)
- **Idioma:** Español (Argentina), código `es_AR`
- **Uso:** el bot avisa al vecino que denunció un robo cuando alguien vio su vehículo y pasaron más de 24 h desde su último mensaje (fuera de la ventana de atención, donde solo se pueden mandar plantillas).

### Texto del cuerpo propuesto

```
Alguien vio tu vehículo robado en {{1}} el {{2}}. Avisamos a los administradores. No intervengas. Llamá al 911.
```

- `{{1}}` = zona (una dirección o "Mar del Plata")
- `{{2}}` = fecha y hora, formato `dd/MM HH:mm`

Va "el" entre las variables y no una coma: Meta rechaza dos variables separadas solo por espacios o signos.

### Ejemplo (el campo "Ejemplos" que pide Meta)

- `{{1}}`: `Güemes 1234`
- `{{2}}`: `10/12 12:05`

Resultado: "Alguien vio tu vehículo robado en Güemes 1234 el 10/12 12:05. Avisamos a los administradores. No intervengas. Llamá al 911."

### Pasos en WhatsApp Manager

1. Entrá a business.facebook.com y abrí **WhatsApp Manager** del negocio que tiene el número de la demo.
2. Menú **Herramientas de la cuenta** > **Plantillas de mensajes** > **Crear plantilla**.
3. Categoría: **Utilidad**. Nombre: `vehiculo_visto`. Idioma: **Español (Argentina)**.
4. No cargues encabezado, pie ni botones.
5. En el cuerpo pegá el texto de arriba. Meta toma `{{1}}` y `{{2}}` como variables.
6. En **Ejemplos de variables** cargá los valores del ejemplo.
7. Enviá a revisión. Suele aprobarse en minutos u horas. Si la reclasifican como Marketing, apelá o ajustá el texto para que sea puramente informativo.
8. Con la plantilla **Aprobada**, el bot ya puede usarla: el código llama a `sendTemplate(telefono, 'vehiculo_visto', [zona, hora])` con idioma `es_AR`.
