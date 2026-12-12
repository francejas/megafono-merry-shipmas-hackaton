/** Formato permitido de una clave de media (uuid + extensión). Whitelist compartida por las rutas de media. */
export const MEDIA_KEY_FORMAT = /^[0-9a-f-]{36}\.[a-z0-9]{2,4}$/;
