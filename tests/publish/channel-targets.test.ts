import { describe, expect, it } from 'vitest';
import { describeTargets } from '@/src/publish/channel/targets';

const g = (over: Record<string, unknown>) => ({ id: 'x@g.us', subject: 'Grupo', owner: undefined, ...over });

describe('describeTargets (destinos posibles para CHANNEL_JID)', () => {
  it('pone primero el grupo de avisos de una comunidad y dice de qué comunidad es', () => {
    const rows = describeTargets([
      g({ id: '1@g.us', subject: 'Amigos' }),
      g({ id: '2@g.us', subject: 'Vecinos MDP', isCommunity: true }),
      g({ id: '3@g.us', subject: 'Avisos', isCommunityAnnounce: true, announce: true, linkedParent: '2@g.us' }),
    ]);
    expect(rows[0]).toEqual({ jid: '3@g.us', name: 'Avisos', kind: 'avisos de la comunidad "Vecinos MDP"' });
    expect(rows.map((r) => r.jid)).toEqual(['3@g.us', '1@g.us']);
  });

  it('deja afuera la comunidad en sí, donde no se puede publicar', () => {
    const rows = describeTargets([g({ id: '2@g.us', subject: 'Vecinos MDP', isCommunity: true })]);
    expect(rows).toEqual([]);
  });

  it('marca los grupos donde solo escriben los admins', () => {
    const rows = describeTargets([g({ id: '5@g.us', subject: 'Alertas', announce: true })]);
    expect(rows).toEqual([{ jid: '5@g.us', name: 'Alertas', kind: 'grupo (solo admins escriben)' }]);
  });
});
