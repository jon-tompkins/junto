import { ImageResponse } from 'next/og';
import { loadBalanceGroups, type BalanceGroup } from './balance-command';
import type { BalancePoint } from './hl-account';

// Telegram /balance as an image: one panel per broker account with the balance,
// account P&L, money in/out, a 30-day balance line (dashed = start + deposits)
// and the bot's own trade stats. `/balance text` still gives the text version.

const green = '#3ddc84', red = '#ff5a5f', dim = '#8b93a1', tile = '#151a22', gold = '#d4a64a';
const col = (n: number) => (n >= 0 ? green : red);
const money = (n: number, dp = 2) => `$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp })}`;
const signed = (n: number, dp = 2) => `${n < 0 ? '−' : '+'}${money(n, dp)}`;

const W = 1200, PAD = 36, CHART_W = 470, CHART_H = 190;

/** SVG path strings for the balance line and the dashed net-deposited line. */
export function sparkPaths(pts: BalancePoint[], w = CHART_W, h = CHART_H): { bal: string; dep: string } | null {
  if (pts.length < 2) return null;
  const t0 = pts[0][0], t1 = pts[pts.length - 1][0];
  const vals = pts.flatMap((p) => [p[1], p[2]]);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (hi - lo < 1e-9) { hi += 1; lo -= 1; }
  const padY = (hi - lo) * 0.08;
  lo -= padY; hi += padY;
  const x = (t: number) => (t1 > t0 ? ((t - t0) / (t1 - t0)) * w : 0);
  const y = (v: number) => h - ((v - lo) / (hi - lo)) * h;
  const line = (i: 1 | 2) => pts.map((p, k) => `${k ? 'L' : 'M'}${x(p[0]).toFixed(1)} ${y(p[i]).toFixed(1)}`).join(' ');
  return { bal: line(1), dep: line(2) };
}

function Tile({ label, value, color, sub }: { label: string; value: string; color?: string; sub?: string }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, background: tile, borderRadius: 12, padding: '14px 18px', marginRight: 12 }}>
      <div style={{ display: 'flex', fontSize: 14, color: dim, letterSpacing: 1 }}>{label}</div>
      <div style={{ display: 'flex', fontSize: 28, fontWeight: 700, marginTop: 4, color: color || '#e8ebf0' }}>{value}</div>
      {sub ? <div style={{ display: 'flex', fontSize: 15, color: dim, marginTop: 2 }}>{sub}</div> : null}
    </div>
  );
}

function panelHeight(g: BalanceGroup): number {
  const chart = !!g.hl && (g.hl.ranges['30D']?.length > 1 || g.hl.ranges.All?.length > 1);
  return (chart ? 330 : 250) + g.stats.length * 150;
}

const title = (g: BalanceGroup) => g.mandates.length > 1
  ? `${g.broker === 'alpaca' ? 'Alpaca' : 'Hyperliquid'} ${g.mode} account · ${g.mandates.length} mandates`
  : g.mandates[0].name.slice(0, 48);

function Panel({ g }: { g: BalanceGroup }) {
  const m = g.mandates[0];
  const a = g.hl;
  const balance = a ? a.balance : g.equity;
  const range = a ? (a.ranges['30D']?.length > 1 ? '30D' : 'All') : null;
  const pts = a && range ? a.ranges[range] : [];
  const paths = sparkPaths(pts);
  const pct = a && a.netDeposited > 0 ? a.pnl / a.netDeposited : null;
  const deposits = a ? a.transfers.filter((t) => t.kind === 'deposit').length : 0;
  const withdrawals = a ? a.transfers.filter((t) => t.kind === 'withdrawal').length : 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', background: '#11151c', border: '1px solid #232a35', borderRadius: 18, padding: '22px 26px', marginTop: 18, height: panelHeight(g) }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ display: 'flex', fontSize: 26, fontWeight: 700 }}>{title(g)}</div>
        <div style={{ display: 'flex', fontSize: 18, color: dim }}>{`${m.broker} · ${m.mode}`}</div>
      </div>

      <div style={{ display: 'flex', marginTop: 14 }}>
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1 }}>
          <div style={{ display: 'flex', fontSize: 18, color: dim }}>Balance</div>
          <div style={{ display: 'flex', fontSize: 60, fontWeight: 800, lineHeight: 1.1 }}>{g.error ? '—' : money(balance || 0)}</div>
          {a ? (
            <div style={{ display: 'flex', fontSize: 24, color: col(a.pnl), marginTop: 6 }}>
              {`${signed(a.pnl)} account P&L${pct != null ? ` (${pct >= 0 ? '+' : '−'}${Math.abs(pct * 100).toFixed(1)}%)` : ''}`}
            </div>
          ) : (
            <div style={{ display: 'flex', fontSize: 18, color: dim, marginTop: 6 }}>
              {g.error ? `Account data unavailable` : 'Deposit history is Hyperliquid-only for now'}
            </div>
          )}
          {a ? (
            <div style={{ display: 'flex', fontSize: 18, color: dim, marginTop: 14 }}>
              {`In ${money(a.deposited, 0)} (${deposits}) · out ${money(a.withdrawn, 0)} (${withdrawals}) · net ${money(a.netDeposited, 0)}`}
            </div>
          ) : null}
        </div>
        {paths ? (
          <div style={{ display: 'flex', flexDirection: 'column', width: CHART_W }}>
            <svg width={CHART_W} height={CHART_H} viewBox={`0 0 ${CHART_W} ${CHART_H}`}>
              <path d={paths.dep} fill="none" stroke={dim} strokeWidth={2} strokeDasharray="6 6" />
              <path d={paths.bal} fill="none" stroke={gold} strokeWidth={3} />
            </svg>
            <div style={{ display: 'flex', fontSize: 14, color: dim, marginTop: 4, justifyContent: 'flex-end' }}>{`${range} balance · dashed = money in`}</div>
          </div>
        ) : null}
      </div>

      {g.stats.map((x, i) => {
        const s = x.stats;
        const rate = s.closed ? Math.round((s.wins / s.closed) * 100) : null;
        return (
          <div key={i} style={{ display: 'flex', flexDirection: 'column', marginTop: 16 }}>
            <div style={{ display: 'flex', fontSize: 16, color: dim, marginBottom: 8 }}>
              {`${g.stats.length > 1 ? `${x.name} · ` : ''}BOT TRADES · ${s.closed} closed${rate != null ? ` · ${s.wins}W/${s.losses}L (${rate}%)` : ''} · ${s.open} open`}
            </div>
            <div style={{ display: 'flex', marginRight: -12 }}>
              <Tile label="REALIZED" value={signed(s.realized)} color={col(s.realized)} sub={`7d ${signed(s.realized7d)}`} />
              <Tile label="LAST 30D" value={signed(s.realized30d)} color={col(s.realized30d)} />
              <Tile label="PROFIT FACTOR" value={s.profitFactor != null ? s.profitFactor.toFixed(2) : '—'} sub={s.closed ? `avg ${signed(s.avgWin)} / ${signed(-s.avgLoss)}` : undefined} />
              <Tile label="LONGS / SHORTS" value={`${signed(s.longPnl, 0)} / ${signed(s.shortPnl, 0)}`} sub={s.best ? `best ${s.best.ticker} ${signed(s.best.pnl, 0)}` : undefined} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

export async function renderBalanceCard(groups: BalanceGroup[], now = new Date()): Promise<Buffer> {
  const H = 110 + groups.reduce((s, g) => s + panelHeight(g) + 18, 0) + 40;
  const stamp = now.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' }) + ' ET';
  const img = new ImageResponse((
    <div style={{ width: W, height: H, display: 'flex', flexDirection: 'column', background: '#0e1116', color: '#e8ebf0', fontFamily: 'sans-serif', padding: `28px ${PAD}px` }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
        <div style={{ display: 'flex', fontSize: 40, fontWeight: 800 }}>Balance</div>
        <div style={{ display: 'flex', fontSize: 18, color: dim }}>{stamp}</div>
      </div>
      {groups.map((g, i) => <Panel key={i} g={g} />)}
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 15, color: dim, marginTop: 16 }}>
        <div style={{ display: 'flex' }}>Account P&L = exchange number (incl. open, fees, funding). Bot trades = closed trades this app placed.</div>
        <div style={{ display: 'flex', fontWeight: 700, color: '#e8ebf0' }}>myjunto<span style={{ color: gold }}>.xyz</span></div>
      </div>
    </div>
  ), { width: W, height: H });
  return Buffer.from(await img.arrayBuffer());
}

export async function buildBalanceCard(userId: string, chatId?: number | string | null): Promise<{ png: Buffer; caption: string } | null> {
  const groups = (await loadBalanceGroups(userId, chatId))
    .sort((a, b) => (b.hl ? b.hl.balance : b.equity ?? -1) - (a.hl ? a.hl.balance : a.equity ?? -1));
  if (!groups.length) return null;
  const total = groups.reduce((s, g) => s + (g.hl ? g.hl.balance : g.equity || 0), 0);
  return { png: await renderBalanceCard(groups), caption: `🏦 <b>Balance</b> ${money(total)} across ${groups.length} account${groups.length > 1 ? 's' : ''} · <code>/balance text</code> for the full breakdown` };
}
