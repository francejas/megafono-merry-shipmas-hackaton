import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/font/google', () => ({ Bricolage_Grotesque: () => ({ variable: 'font-pub' }) }));

const render = async () => {
  const mod = (await import('@/app/privacidad/page')) as { default: () => React.ReactElement };
  return renderToStaticMarkup(createElement(mod.default));
};

describe('política de privacidad (URL que pide Meta para publicar la app)', () => {
  it('explica qué datos se guardan, quién los recibe y cómo pedir el borrado', async () => {
    const html = await render();
    expect(html).toContain('Política de privacidad');
    expect(html).toContain('Qué datos guardamos');
    expect(html).toContain('Google Gemini');
    expect(html).toContain('id="borrar-datos"');
    expect(html).toContain('href="mailto:');
    expect(html).toContain('Ley 25.326');
  });

  it('usa solo la marca de la demo', async () => {
    const html = await render();
    expect(html).toContain('Alertas MDP');
    expect(html).not.toMatch(/robos\s*mdp/i);
  });

  it('el pie de las páginas públicas enlaza a la política', async () => {
    const { PublicShell } = await import('@/app/public-shell');
    const html = renderToStaticMarkup(createElement(PublicShell, null, 'contenido'));
    expect(html).toContain('href="/privacidad"');
  });
});
