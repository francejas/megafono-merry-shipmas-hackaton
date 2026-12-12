// Genera public/watermark-demo.png: marca neutra "Alertas MDP · Demo".
// Texto blanco con contorno oscuro: legible sobre fotos claras y oscuras. Fondo transparente.
// Uso: npx tsx scripts/make-watermark.ts
import sharp from 'sharp';

const W = 1200;
const H = 220;

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <filter id="sombra" x="-5%" y="-20%" width="110%" height="150%">
      <feDropShadow dx="0" dy="6" stdDeviation="8" flood-color="#000" flood-opacity="0.55"/>
    </filter>
  </defs>
  <g filter="url(#sombra)">
    <text x="${W / 2}" y="${H / 2}" text-anchor="middle" dominant-baseline="central"
      font-family="Arial, Helvetica, sans-serif" font-size="108" font-weight="700" letter-spacing="2"
      fill="#ffffff" stroke="#111827" stroke-width="14" stroke-linejoin="round" paint-order="stroke fill">Alertas MDP · Demo</text>
  </g>
</svg>`;

await sharp(Buffer.from(svg)).png().toFile('public/watermark-demo.png');
console.log('public/watermark-demo.png generado');
