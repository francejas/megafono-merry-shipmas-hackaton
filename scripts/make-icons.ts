// Genera los íconos de la PWA en public/icons: baliza ámbar sobre azul mar.
// Uso: npx tsx scripts/make-icons.ts
import { mkdir } from 'node:fs/promises';
import sharp from 'sharp';

// `safe` achica el motivo para el ícono maskable (el SO recorta hasta un 20 % por lado).
const svg = (safe: number) => `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <rect width="512" height="512" fill="#0b1f2a"/>
  <g transform="translate(256 256) scale(${safe}) translate(-256 -256)">
    <circle cx="256" cy="256" r="190" fill="none" stroke="#f2a81d" stroke-opacity="0.25" stroke-width="22"/>
    <circle cx="256" cy="256" r="120" fill="none" stroke="#f2a81d" stroke-opacity="0.55" stroke-width="22"/>
    <circle cx="256" cy="256" r="52" fill="#f2a81d"/>
  </g>
</svg>`;

await mkdir('public/icons', { recursive: true });
const render = (safe: number, size: number, file: string) =>
  sharp(Buffer.from(svg(safe))).resize(size, size).png().toFile(`public/icons/${file}`);

await render(1, 192, 'icon-192.png');
await render(1, 512, 'icon-512.png');
await render(0.7, 512, 'icon-maskable-512.png');
console.log('public/icons generados');
