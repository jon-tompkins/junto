import { ImageResponse } from 'next/og';
import { getSupabase } from '@/lib/db/client';
import { loadUserMandates } from './telegram-commands';
import { closeStats, fmtPx, fmtPct, fmtHeld } from './close-card';
import { buildExitLegs, hasTrims, loadHlExitData, type ExitLeg } from './history-legs';

// Telegram /history as an image: a long list of closed trades (newest first) with
// mandate, entry → exit, hold time, realized P&L and return on margin.
// `/history 100` shows more rows (capped). Returns null when nothing has closed.
// Hyperliquid trades that were scaled down get one indented sub-row per exit
// (trims + final close), rebuilt from HL fills — see history-legs.ts.

export const HISTORY_DEFAULT = 50;
export const HISTORY_MAX = 120;

export function historyLimit(arg: string | null | undefined): number {
  const n = parseInt(String(arg || ''), 10);
  return Number.isFinite(n) && n > 0 ? Math.min(HISTORY_MAX, n) : HISTORY_DEFAULT;
}

const usd = (n: number) => `${n >= 0 ? '+' : '−'}$${Math.abs(n).toFixed(2)}`;
const etDate = (iso: string) =>
  new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' });

export async function buildHistoryCard(userId: string, chatId?: number | string | null, limit = HISTORY_DEFAULT): Promise<{ png: Buffer; caption: string } | null> {
  const mandates = await loadUserMandates(userId, { chatId });
  if (!mandates.length) return null;
  const nameOf = new Map(mandates.map((m) => [m.id, m.name]));
  const { data } = await getSupabase()
    .from('trades')
    .select('*')
    .in('mandate_id', mandates.map((m) => m.id))
    .eq('status', 'closed')
    .not('exit_at', 'is', null)
    .order('exit_at', { ascending: false })
    .limit(limit);
  const trades = (data || []) as any[];
  if (!trades.length) return null;

  // Exit legs per HL mandate (best effort: HL down → plain rows).
  const legsByTrade = new Map<string, ExitLeg[]>();
  await Promise.all(mandates.filter((m: any) => m.broker === 'hyperliquid' && m.hl_wallet_address).map(async (m: any) => {
    const mine = trades.filter((t) => t.mandate_id === m.id);
    if (!mine.length) return;
    const since = Math.min(...mine.map((t) => Date.parse(t.entry_at || t.created_at))) - 3600_000;
    const { fills, orderTypes } = await loadHlExitData(m.hl_wallet_address, m.mode, since);
    for (const [id, legs] of buildExitLegs(mine, fills, orderTypes)) legsByTrade.set(id, legs);
  }));

  const rows = trades.map((t) => {
    const pnl = t.realized_pnl_usd != null ? Number(t.realized_pnl_usd) : null;
    const legs = legsByTrade.get(t.id);
    const trimmed = hasTrims(legs) ? legs : null;
    const origQty = trimmed ? trimmed.reduce((n, l) => n + l.sz, 0) : null;
    return { t, s: closeStats(t, t.exit_price != null ? Number(t.exit_price) : null, pnl, t.exit_at, origQty), pnl, mandate: nameOf.get(t.mandate_id) || '', legs: trimmed, origQty };
  });
  const sum = rows.reduce((n, r) => n + (r.pnl || 0), 0);
  const wins = rows.filter((r) => (r.pnl || 0) > 0).length;
  const green = '#3ddc84', red = '#ff5a5f', dim = '#8b93a1';
  const c = (n: number) => (n >= 0 ? green : red);
  const W = 1200, ROW = 58, HEAD = 150, SUB = 30;
  const subRows = rows.reduce((n, r) => n + (r.legs ? r.legs.length : 0), 0);
  const H = HEAD + 40 + rows.length * ROW + subRows * SUB + 60;
  const kindLabel: Record<ExitLeg['kind'], string> = { trim: 'trim', stop: 'stop', target: 'target', close: 'close' };
  const qtyFmt = (n: number) => (n >= 100 ? n.toLocaleString('en-US', { maximumFractionDigits: 0 }) : String(+n.toPrecision(4)));
  const oldest = rows[rows.length - 1].t.exit_at;

  const img = new ImageResponse((
    <div style={{ width: W, height: H, display: 'flex', flexDirection: 'column', background: '#0e1116', color: '#e8ebf0', fontFamily: 'sans-serif', padding: '28px 36px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', height: HEAD - 28 }}>
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <div style={{ display: 'flex', fontSize: 22, color: dim }}>Trade history · last {rows.length} closed</div>
          <div style={{ display: 'flex', fontSize: 56, fontWeight: 700, color: c(sum) }}>{usd(sum)}</div>
          <div style={{ display: 'flex', fontSize: 19, color: dim }}>{wins}W / {rows.length - wins}L ({Math.round((wins / rows.length) * 100)}%) · since {etDate(oldest)}</div>
        </div>
        <div style={{ display: 'flex', fontSize: 18, color: dim }}>{etDate(new Date().toISOString())} ET</div>
      </div>
      <div style={{ display: 'flex', fontSize: 15, color: dim, height: 40, alignItems: 'center', borderBottom: '1px solid #232a35' }}>
        <div style={{ display: 'flex', width: 170 }}>CLOSED (ET)</div>
        <div style={{ display: 'flex', width: 330 }}>TRADE</div>
        <div style={{ display: 'flex', width: 260, justifyContent: 'flex-end' }}>ENTRY → EXIT</div>
        <div style={{ display: 'flex', width: 110, justifyContent: 'flex-end' }}>HELD</div>
        <div style={{ display: 'flex', width: 258, justifyContent: 'flex-end' }}>P&L · ROE</div>
      </div>
      {rows.map(({ s, pnl, mandate, legs, origQty }, i) => (
        <div key={i} style={{ display: 'flex', flexDirection: 'column', borderBottom: '1px solid #1a2029' }}>
        <div style={{ display: 'flex', alignItems: 'center', height: ROW, fontSize: 22 }}>
          <div style={{ display: 'flex', width: 170, fontSize: 18, color: dim }}>{s.closedAt ? etDate(s.closedAt) : '—'}</div>
          <div style={{ display: 'flex', flexDirection: 'column', width: 330 }}>
            <div style={{ display: 'flex', fontWeight: 700 }}>
              {s.ticker}<span style={{ marginLeft: 10, fontSize: 15, color: s.side === 'long' ? green : red }}>{s.side.toUpperCase()}{s.leverage ? ` ${s.leverage}x` : ''}</span>
            </div>
            <div style={{ display: 'flex', fontSize: 13, color: dim }}>{origQty ? `size ${qtyFmt(origQty)} · ` : ''}{mandate.length > 32 ? `${mandate.slice(0, 31)}…` : mandate}</div>
          </div>
          <div style={{ display: 'flex', width: 260, justifyContent: 'flex-end', alignItems: 'center', fontSize: 19, color: dim }}>
            <span>{s.entry ? fmtPx(s.entry) : '—'}</span><span style={{ marginLeft: 6, marginRight: 6 }}>→</span><span style={{ color: '#e8ebf0' }}>{s.exit ? fmtPx(s.exit) : '—'}</span>{legs && <span style={{ marginLeft: 6, fontSize: 13 }}>avg</span>}
          </div>
          <div style={{ display: 'flex', width: 110, justifyContent: 'flex-end', fontSize: 18, color: dim }}>{s.heldMs != null ? fmtHeld(s.heldMs) : '—'}</div>
          <div style={{ display: 'flex', width: 258, justifyContent: 'flex-end', alignItems: 'baseline', color: c(pnl || 0) }}>
            <span style={{ fontWeight: 700 }}>{pnl != null ? usd(pnl) : 'n/a'}</span>
            {s.roe != null && <span style={{ marginLeft: 10, fontSize: 16 }}>{fmtPct(s.roe)}</span>}
          </div>
        </div>
        {legs && legs.map((l, j) => (
          <div key={j} style={{ display: 'flex', alignItems: 'center', height: SUB, fontSize: 16, color: dim }}>
            <div style={{ display: 'flex', width: 170 }}>{etDate(new Date(l.time).toISOString())}</div>
            <div style={{ display: 'flex', width: 330, paddingLeft: 14, alignItems: 'center' }}><div style={{ display: 'flex', width: 10, height: 12, marginTop: -8, borderLeft: `2px solid ${dim}`, borderBottom: `2px solid ${dim}` }} /><span style={{ marginLeft: 8, color: l.kind === 'trim' ? '#e8ebf0' : dim }}>{kindLabel[l.kind]} {qtyFmt(l.sz)}</span></div>
            <div style={{ display: 'flex', width: 260, justifyContent: 'flex-end' }}>@ {fmtPx(l.px)}</div>
            <div style={{ display: 'flex', width: 110 }} />
            <div style={{ display: 'flex', width: 258, justifyContent: 'flex-end', color: c(l.pnl) }}>{usd(l.pnl)}</div>
          </div>
        ))}
        </div>
      ))}
      <div style={{ display: 'flex', fontSize: 15, color: dim, marginTop: 'auto' }}>ROE = return on margin · indented rows = scale-downs · /history 100 for more rows · myjunto.xyz</div>
    </div>
  ), { width: W, height: H });

  const png = Buffer.from(await img.arrayBuffer());
  return { png, caption: `📜 <b>History</b> · last ${rows.length} closed · <b>${usd(sum)}</b> · ${wins}W/${rows.length - wins}L` };
}
