import type { GroupMetadata } from 'baileys';

export interface ChannelTarget {
  jid: string;
  name: string;
  kind: string;
}

type GroupLike = Pick<GroupMetadata, 'id' | 'subject'> &
  Partial<Pick<GroupMetadata, 'announce' | 'isCommunity' | 'isCommunityAnnounce' | 'linkedParent'>>;

/**
 * Lista los grupos de la cuenta vinculada que sirven como CHANNEL_JID, con el grupo de avisos de una comunidad
 * primero. La comunidad en sí queda afuera: no admite mensajes, se publica en su grupo de avisos.
 */
export function describeTargets(groups: GroupLike[]): ChannelTarget[] {
  const byId = new Map(groups.map((g) => [g.id, g]));
  const kindOf = (g: GroupLike): string => {
    if (g.isCommunityAnnounce) {
      const parent = g.linkedParent ? byId.get(g.linkedParent)?.subject : undefined;
      return parent ? `avisos de la comunidad "${parent}"` : 'avisos de una comunidad';
    }
    return g.announce ? 'grupo (solo admins escriben)' : 'grupo';
  };
  return groups
    .filter((g) => !g.isCommunity)
    .sort((a, b) => Number(!!b.isCommunityAnnounce) - Number(!!a.isCommunityAnnounce))
    .map((g) => ({ jid: g.id, name: g.subject, kind: kindOf(g) }));
}
