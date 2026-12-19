import { ImageResponse } from 'next/og';
import { computePnl } from './telegram-commands';
import { loadPositionRows } from './positions-card';

// Telegram /pnl as an image: equity + total P&L headline, realized today / 7d /
// all-time + unrealized tiles, win rate, open positions, then the most recent
// closes (the long closed-trade list lives on the separate /history card).
// Returns null when the user has no mandates (caller falls back to text).

const usd = (n: number) => `${n >= 0 ? '+' : '-'}$${Math.abs(n).toFixed(2)}`;

export async function buildPnlCard(userId: string, chatId?: number | string | null): Promise<{ png: Buffer; caption: string } | null> {
  const [p, open] = await Promise.all([computePnl(userId, chatId), loadPositionRows(userId, chatId).catch(() => [])]);
  if (!p) return null;
  // Open rows carry live marks per position (HL + broker + price fallback), so
  // they're the better unrealized figure whenever we have them.
  const unrealized = open.length ? open.reduce((a, r) => a + (r.pnl || 0), 0) : p.unrealized;
  const total = p.realizedAll + unrealized;
  const green = '#3ddc84', red = '#ff5a5f', dim = '#8b93a1';
  const c = (n: number) => (n >= 0 ? green : red);
  const W = 1200, ROW = 62;
  const CROW = 52;
  const H = 470 + (open.length ? 70 + open.length * ROW : 50) + (p.recent.length ? 50 + p.recent.length * CROW : 0) - (open.length && p.recent.length ? 30 : 0);
  const et = (iso: string) => new Date(iso).toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const px = (n: number | null) => (n == null ? '—' : n >= 1000 ? n.toFixed(1) : n >= 1 ? n.toFixed(2) : n.toPrecision(4));
  const money = (n: number) => `$${n >= 1000 ? `${(n / 1000).toFixed(1)}k` : n.toFixed(0)}`;
  const winRate = p.closedCount ? Math.round((p.wins / p.closedCount) * 100) : null;

  const base = p.equity && p.equity > 0 ? p.equity : null;
  const pctOf = (n: number) => (base ? `${n >= 0 ? '+' : '-'}${(Math.abs(n) / base * 100).toFixed(1)}%` : '');
  const tiles: Array<{ label: string; v: number }> = [
    { label: 'REALIZED TODAY (UTC)', v: p.realizedToday },
    { label: 'REALIZED 7D', v: p.realized7d },
    { label: 'REALIZED ALL-TIME', v: p.realizedAll },
    { label: 'UNREALIZED (OPEN)', v: unrealized },
  ];

  const img = new ImageResponse((
    <div style={{ width: W, height: H, display: 'flex', flexDirection: 'column', background: '#0e1116', color: '#e8ebf0', fontFamily: 'sans-serif', padding: '28px 36px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <div style={{ display: 'flex', fontSize: 22, color: dim }}>Total P&L (realized + open)</div>
          <div style={{ display: 'flex', fontSize: 64, fontWeight: 700, color: c(total) }}>{usd(total)}</div>
          {base && <div style={{ display: 'flex', fontSize: 22, color: c(total) }}>{pctOf(total)} of equity</div>}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end' }}>
          {p.equity != null && <div style={{ display: 'flex', fontSize: 22, color: dim }}>Equity</div>}
          {p.equity != null && <div style={{ display: 'flex', fontSize: 44, fontWeight: 700 }}>${p.equity.toFixed(2)}</div>}
          <div style={{ display: 'flex', fontSize: 16, color: dim, marginTop: 4 }}>{new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC</div>
        </div>
      </div>
      <div style={{ display: 'flex', marginTop: 28 }}>
        {tiles.map((t, i) => (
          <div key={i} style={{ display: 'flex', flexDirection: 'column', flex: 1, background: '#151a22', borderRadius: 14, padding: '18px 22px', marginRight: i < 3 ? 14 : 0 }}>
            <div style={{ display: 'flex', fontSize: 15, color: dim }}>{t.label}</div>
            <div style={{ display: 'flex', fontSize: 34, fontWeight: 700, marginTop: 6, color: c(t.v) }}>{usd(t.v)}</div>
            {base && <div style={{ display: 'flex', fontSize: 16, color: c(t.v), marginTop: 2 }}>{pctOf(t.v)} of equity</div>}
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', fontSize: 18, color: dim, marginTop: 18 }}>
        {p.closedCount} closed trades{winRate != null ? ` · ${winRate}% win rate (${p.wins}W / ${p.closedCount - p.wins}L)` : ''}
      </div>
      {open.length > 0 ? (
        <div style={{ display: 'flex', flexDirection: 'column', marginTop: 22 }}>
          <div style={{ display: 'flex', fontSize: 16, color: dim, height: 40, alignItems: 'center', borderBottom: '1px solid #232a35' }}>
            <div style={{ display: 'flex', width: 330 }}>OPEN POSITIONS · {open.length}</div>
            <div style={{ display: 'flex', width: 120, justifyContent: 'flex-end' }}>SIZE</div>
            <div style={{ display: 'flex', width: 330, justifyContent: 'flex-end' }}>ENTRY → MARK</div>
            <div style={{ display: 'flex', width: 348, justifyContent: 'flex-end' }}>UNREALIZED</div>
          </div>
          {open.map((r, i) => (
            <div key={i} style={{ display: 'flex', alignItems: 'center', height: ROW, borderBottom: '1px solid #1a2029', fontSize: 24 }}>
              <div style={{ display: 'flex', flexDirection: 'column', width: 330 }}>
                <div style={{ display: 'flex', fontWeight: 700 }}>
                  {r.ticker}<span style={{ marginLeft: 10, fontSize: 16, color: r.side === 'long' ? green : red }}>{r.side.toUpperCase()}{r.lev ? ` ${r.lev}x` : ''}</span>
                </div>
                <div style={{ display: 'flex', fontSize: 13, color: dim }}>{r.mandate.slice(0, 30)}</div>
              </div>
              <div style={{ display: 'flex', width: 120, justifyContent: 'flex-end' }}>{money(r.size)}</div>
              <div style={{ display: 'flex', width: 330, justifyContent: 'flex-end', alignItems: 'center', fontSize: 21, color: dim }}><span>{px(r.entry)}</span><span style={{ marginLeft: 8, marginRight: 8 }}>→</span><span style={{ color: '#e8ebf0' }}>{px(r.mark)}</span></div>
              <div style={{ display: 'flex', width: 348, justifyContent: 'flex-end', alignItems: 'baseline', color: c(r.pnl) }}>
                <span style={{ fontWeight: 700 }}>{usd(r.pnl)}</span>
                {r.roePct != null && <span style={{ marginLeft: 10, fontSize: 16 }}>{r.roePct >= 0 ? '+' : ''}{r.roePct.toFixed(1)}%</span>}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div style={{ display: 'flex', fontSize: 18, color: dim, marginTop: 22 }}>No open positions.</div>
      )}
      {p.recent.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', marginTop: 28 }}>
          <div style={{ display: 'flex', fontSize: 16, color: dim, height: 40, alignItems: 'center', borderBottom: '1px solid #232a35' }}>
            <div style={{ display: 'flex', width: 450 }}>RECENT CLOSES</div>
            <div style={{ display: 'flex', width: 330, justifyContent: 'flex-end' }}>CLOSED (ET)</div>
            <div style={{ display: 'flex', width: 348, justifyContent: 'flex-end' }}>REALIZED</div>
          </div>
          {p.recent.map((r, i) => (
            <div key={i} style={{ display: 'flex', alignItems: 'center', height: CROW, borderBottom: '1px solid #1a2029', fontSize: 22 }}>
              <div style={{ display: 'flex', width: 450, fontWeight: 700 }}>
                {r.ticker}<span style={{ marginLeft: 10, fontSize: 15, color: r.side === 'long' ? green : red }}>{String(r.side || '').toUpperCase()}</span>
              </div>
              <div style={{ display: 'flex', width: 330, justifyContent: 'flex-end', fontSize: 19, color: dim }}>{r.exitAt ? et(r.exitAt) : '—'}</div>
              <div style={{ display: 'flex', width: 348, justifyContent: 'flex-end', color: c(r.pnl), fontWeight: 700 }}>{usd(r.pnl)}</div>
            </div>
          ))}
        </div>
      )}
      <div style={{ display: 'flex', fontSize: 15, color: dim, marginTop: 'auto' }}>Full trade history: /history</div>
    </div>
  ), { width: W, height: H });

  const png = Buffer.from(await img.arrayBuffer());
  return { png, caption: `📈 Total P&L <b>${usd(total)}</b>${p.equity != null ? ` · equity $${p.equity.toFixed(2)}` : ''}` };
}
