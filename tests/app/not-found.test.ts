import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/font/google', () => ({ Bricolage_Grotesque: () => ({ variable: 'font-pub' }) }));

const render = async (path: string) => {
  const mod = (await import(path)) as { default: () => React.ReactElement };
  return renderToStaticMarkup(createElement(mod.default));
};

describe('páginas de no encontrado (D-3)', () => {
  it('una dirección inexistente muestra un texto genérico y el link al mapa', async () => {
    const html = await render('@/app/not-found');
    expect(html).toContain('Esta página no existe');
    expect(html).not.toContain('reporte');
    expect(html).toContain('href="/"');
  });

  it('un reporte inexistente o no público mantiene su texto propio', async () => {
    const html = await render('@/app/r/[id]/not-found');
    expect(html).toContain('Este reporte no está disponible');
    expect(html).toContain('href="/"');
  });
});
