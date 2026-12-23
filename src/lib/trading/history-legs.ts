// Exit legs for /history: a Hyperliquid trade can be scaled down (trims) before
// the final close, but the trades row only keeps the leftover qty and a blended
// exit price. Rebuild each exit from HL's own fill history so the card can show
// "trim 0.10 @ 693 → trim 0.16 @ 816.7 → stop 0.13 @ 719.59" under the trade.
// Display only — nothing here feeds trading decisions.

export interface HlFill {
  coin: string;
  px: string;
  sz: string;
  dir: string;
  time: number;
  oid: number;
  closedPnl: string;
  fee: string;
  startPosition: string;
}

export interface ExitLeg {
  kind: 'trim' | 'stop' | 'target' | 'close';
  sz: number;
  px: number; // size-weighted across fills of one order
  pnl: number; // closedPnl net of the close fee
  time: number;
}

export interface LegTrade {
  id: string;
  ticker: string;
  side: string;
  entry_at: string | null;
  exit_at: string | null;
}

const EPS = 1e-9;
const norm = (s: string) => String(s || '').toUpperCase().replace(/-PERP$/, '');

/**
 * Assign close fills to trades and fold them into exit legs.
 * A close fill belongs to the same-coin, same-side trade with the latest
 * entry_at at or before the fill (small clock skew allowed), and no later than
 * a grace window after that trade's exit_at. Fills of one order (same oid) are
 * merged so a single order filling in pieces isn't mistaken for trims.
 */
export function buildExitLegs(
  trades: LegTrade[],
  fills: HlFill[],
  orderTypes: Map<number, string> = new Map(),
): Map<string, ExitLeg[]> {
  const SKEW = 2 * 60_000; // entry_at is written a few seconds after the fill
  const GRACE = 10 * 60_000; // exit_at can lag the closing fill
  const out = new Map<string, ExitLeg[]>();
  const byKey = new Map<string, LegTrade[]>();
  for (const t of trades) {
    if (!t.entry_at) continue;
    const k = `${norm(t.ticker)}|${t.side}`;
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k)!.push(t);
  }
  for (const list of byKey.values()) list.sort((a, b) => Date.parse(a.entry_at!) - Date.parse(b.entry_at!));

  const grouped = new Map<string, Map<number, HlFill[]>>();
  for (const f of fills) {
    const side = f.dir === 'Close Long' ? 'long' : f.dir === 'Close Short' ? 'short' : null;
    if (!side) continue;
    const list = byKey.get(`${norm(f.coin)}|${side}`);
    if (!list) continue;
    let owner: LegTrade | null = null;
    for (const t of list) if (Date.parse(t.entry_at!) - SKEW <= f.time) owner = t;
    if (!owner) continue;
    if (owner.exit_at && f.time > Date.parse(owner.exit_at) + GRACE) continue;
    if (!grouped.has(owner.id)) grouped.set(owner.id, new Map());
    const m = grouped.get(owner.id)!;
    if (!m.has(f.oid)) m.set(f.oid, []);
    m.get(f.oid)!.push(f);
  }

  for (const [tradeId, orders] of grouped) {
    const legs = [...orders.entries()].map(([oid, fs]) => {
      const sz = fs.reduce((n, f) => n + Number(f.sz), 0);
      const px = fs.reduce((n, f) => n + Number(f.px) * Number(f.sz), 0) / (sz || 1);
      const pnl = fs.reduce((n, f) => n + Number(f.closedPnl) - Number(f.fee), 0);
      const time = Math.max(...fs.map((f) => f.time));
      const remaining = Math.min(...fs.map((f) => Math.abs(Number(f.startPosition)) - Number(f.sz)));
      const ot = (orderTypes.get(oid) || '').toLowerCase();
      const final = remaining <= EPS;
      const kind: ExitLeg['kind'] = !final ? 'trim' : ot.includes('take profit') ? 'target' : ot.includes('stop') ? 'stop' : 'close';
      return { kind, sz, px, pnl, time };
    }).sort((a, b) => a.time - b.time);
    out.set(tradeId, legs);
  }
  return out;
}

/** Only worth drawing sub-rows when the position was actually scaled down. */
export const hasTrims = (legs: ExitLeg[] | undefined): legs is ExitLeg[] => !!legs && legs.some((l) => l.kind === 'trim');

/** Fetch close fills + order types for one HL wallet since `sinceMs`. Never throws. */
export async function loadHlExitData(user: string, mode: string, sinceMs: number): Promise<{ fills: HlFill[]; orderTypes: Map<number, string> }> {
  const url = mode === 'live' ? 'https://api.hyperliquid.xyz/info' : 'https://api.hyperliquid-testnet.xyz/info';
  const info = async (body: unknown) => {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store', signal: AbortSignal.timeout(6000) });
    if (!r.ok) throw new Error(`HL ${r.status}`);
    return r.json();
  };
  const [fills, orders] = await Promise.all([
    info({ type: 'userFillsByTime', user, startTime: Math.max(0, sinceMs), aggregateByTime: true }).catch(() => []),
    info({ type: 'historicalOrders', user }).catch(() => []),
  ]);
  const orderTypes = new Map<number, string>();
  for (const o of Array.isArray(orders) ? orders : []) if (o?.order?.oid != null) orderTypes.set(Number(o.order.oid), String(o.order.orderType || ''));
  return { fills: Array.isArray(fills) ? fills : [], orderTypes };
}
