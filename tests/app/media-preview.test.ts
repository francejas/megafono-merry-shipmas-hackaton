import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));

const render = async (m: Record<string, unknown>) => {
  const { MediaPreview } = await import('@/app/admin/(panel)/reports/[id]/report-workbench');
  const media = { id: 'm1', kind: 'image', originalKey: 'o.jpg', derivedKey: 'd.jpg', excluded: false, foreignWatermark: false, ...m };
  return renderToStaticMarkup(createElement(MediaPreview, { m: media as never, label: 'Archivo 1' }));
};

describe('vista previa de imágenes en el panel', () => {
  it('muestra la foto entera (sin recortar) y un botón para verla en grande', async () => {
    const html = await render({});
    expect(html).toContain('object-contain');
    expect(html).not.toContain('object-cover');
    expect(html).toContain('aria-label="Ver Archivo 1, original, en grande"');
    expect(html).toContain('aria-label="Ver Archivo 1, con marca de agua, en grande"');
    expect(html).toContain('<dialog');
  });

  it('sin derivado todavía, avisa que se genera al aprobar y no ofrece agrandarlo', async () => {
    const html = await render({ derivedKey: null });
    expect(html).toContain('Se genera al aprobar');
    expect(html).not.toContain('con marca de agua, en grande');
  });
});
