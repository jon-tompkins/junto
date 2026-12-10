import raw from '@/data/pods.json';

export type PodTier = 'right' | 'promising' | 'other';

export interface PodCall {
  t: string; // ticker
  s: string; // stance
  a: number; // alpha vs benchmark, %
  d: number; // days held / open
  e: string; // entry date
  o: 0 | 1; // still open (marked to market, half weight)
}

export interface PodNode {
  id: string; // lowercase handle
  kind: 'tracked' | 'candidate';
  c: number; // pod id
  x: number;
  y: number;
  avatar: string | null;
  tier?: PodTier;
  score?: number;
  n?: number;
  nOpen?: number;
  alpha?: number;
  median?: number;
  hit?: number;
  pf?: number;
  pfx?: number;
  pm?: number;
  months?: number;
  days?: number;
  top?: string[];
  tweets?: number;
  lastTweet?: string | null;
  quiet?: boolean;
  calls?: PodCall[];
  by?: string[];
  inter?: number;
  known?: boolean;
}

export interface PodLink {
  s: string;
  t: string;
  w: number;
  kind: 'direct' | 'shared';
}

export interface PodsData {
  generated: string;
  silentDays: number;
  dropDays: number;
  dropped: string[];
  /** cluster id -> public junto id (one junto per pod, members synced weekly). */
  juntos?: Record<string, string>;
  clusters: Record<string, string>;
  nodes: PodNode[];
  links: PodLink[];
  w: number;
  h: number;
}

export const PODS = raw as unknown as PodsData;

// Fixed, distinguishable hues on the dark ink background (one per pod id).
export const POD_COLORS = ['#e0b45c', '#6fb3d2', '#c78bd6', '#7fc98f', '#e07a6a', '#5fc4b8', '#d9a0b4', '#a3a8e6', '#c9c26b', '#9aa0a6'];
export const podColor = (c: number) => POD_COLORS[c % POD_COLORS.length];

export const TIER_LABEL: Record<PodTier, string> = { right: 'Right', promising: 'Promising', other: 'Tracked' };

export const signed = (x: number | null | undefined, digits = 1) =>
  x == null ? '—' : `${x >= 0 ? '+' : ''}${x.toFixed(digits)}%`;

export function podSummary(data: PodsData = PODS) {
  return Object.entries(data.clusters)
    .map(([id, label]) => {
      const c = Number(id);
      const members = data.nodes.filter((n) => n.c === c);
      const tracked = members.filter((n) => n.kind === 'tracked').sort((a, b) => (b.score ?? -99) - (a.score ?? -99));
      const tk = new Map<string, number>();
      for (const n of tracked) for (const t of n.top ?? []) tk.set(t, (tk.get(t) ?? 0) + 1);
      return {
        id: c,
        label,
        juntoId: data.juntos?.[id] ?? null,
        members,
        tracked,
        stars: tracked.filter((n) => n.tier === 'right' || n.tier === 'promising'),
        candidates: members.filter((n) => n.kind === 'candidate'),
        tickers: [...tk.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([t]) => t),
      };
    })
    .sort((a, b) => b.stars.length - a.stars.length || b.members.length - a.members.length);
}
