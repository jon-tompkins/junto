import { ImageResponse } from 'next/og';
import { sendTelegramMessage, sendTelegramPhoto } from '@/lib/telegram/client';
import { getUserTelegramChatId } from '@/lib/telegram/link';
import type { Mandate } from './types';

// Shareable card for a closed trade: big % return, ticker/side/leverage,
// entry → exit, $ P&L, time held. 1200×630 so it previews cleanly on X too.

export interface CloseStats {
  ticker: string; side: 'long' | 'short'; leverage: number | null;
  entry: number | null; exit: number | null;
  pnl: number | null;
  roe: number | null;        // P&L ÷ margin used (what HL shows on its own share card)
  move: number | null;       // side-adjusted price move
  heldMs: number | null;
  closedAt: string | null;
}

// closedQty = total size closed over the trade's life (trims + final exit). When it is larger
// than the row's qty (scale-downs shrink the row), ROE uses it so trims aren't counted twice.
export function closeStats(trade: any, exitPrice: number | null, pnl: number | null, closedAt?: string | null, closedQty?: number | null): CloseStats {
  const side: 'long' | 'short' = trade.side === 'short' ? 'short' : 'long';
  // entry_price is stored rounded; the fill price is more precise when we have it.
  const entry = Number(trade.execution_price) || Number(trade.entry_price) || null;
  const exit = exitPrice != null && Number(exitPrice) > 0 ? Number(exitPrice) : null;
  const qty = Math.max(Math.abs(Number(trade.qty) || 0), Number(closedQty) || 0);
  const lev = Number(trade.leverage) > 0 ? Number(trade.leverage) : null;
  const notional = entry && qty ? entry * qty : null;
  const margin = notional ? notional / (lev || 1) : null;
  const move = entry && exit ? ((exit - entry) / entry) * (side === 'short' ? -1 : 1) : null;
  const roe = pnl != null && margin ? pnl / margin : move != null ? move * (lev || 1) : null;
  const start = trade.entry_at || trade.created_at;
  const end = closedAt || trade.exit_at || null;
  const heldMs = start && end ? Math.max(0, new Date(end).getTime() - new Date(start).getTime()) : null;
  return { ticker: String(trade.ticker).toUpperCase(), side, leverage: lev, entry, exit, pnl, roe, move, heldMs, closedAt: end };
}

export const fmtPx = (n: number) => (n >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 1 }) : n >= 1 ? n.toFixed(2) : n.toPrecision(4));
export const fmtPct = (r: number) => `${r >= 0 ? '+' : '−'}${Math.abs(r * 100).toFixed(Math.abs(r) >= 1 ? 0 : 1)}%`;
export function fmtHeld(ms: number): string {
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

export async function renderCloseCard(s: CloseStats, mandateName: string): Promise<Buffer> {
  const W = 1200, H = 630;
  const up = (s.pnl ?? s.roe ?? 0) >= 0;
  const accent = up ? '#3ddc84' : '#ff5a5f';
  const dim = '#8b93a1';
  const sideColor = s.side === 'long' ? '#3ddc84' : '#ff5a5f';
  const closed = s.closedAt ? new Date(s.closedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' }) : '';
  const stat = (label: string, value: string) => (
    <div style={{ display: 'flex', flexDirection: 'column', marginRight: 64 }}>
      <div style={{ display: 'flex', fontSize: 20, color: dim, letterSpacing: 2 }}>{label}</div>
      <div style={{ display: 'flex', fontSize: 36, fontWeight: 700, marginTop: 6 }}>{value}</div>
    </div>
  );
  const img = new ImageResponse((
    <div style={{
      width: W, height: H, display: 'flex', flexDirection: 'column', justifyContent: 'space-between',
      background: `linear-gradient(135deg, #0e1116 0%, #0e1116 55%, ${up ? '#0f2a1d' : '#2a1012'} 100%)`,
      color: '#e8ebf0', fontFamily: 'sans-serif', padding: '52px 64px',
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ display: 'flex', alignItems: 'center' }}>
          <div style={{ display: 'flex', fontSize: 64, fontWeight: 800 }}>{s.ticker}</div>
          <div style={{ display: 'flex', marginLeft: 22, padding: '6px 16px', borderRadius: 10, border: `2px solid ${sideColor}`, color: sideColor, fontSize: 26, fontWeight: 700 }}>
            {s.side.toUpperCase()}{s.leverage ? ` ${s.leverage}x` : ''}
          </div>
        </div>
        <div style={{ display: 'flex', fontSize: 24, color: dim }}>{closed}</div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column' }}>
        <div style={{ display: 'flex', fontSize: 168, fontWeight: 800, color: accent, lineHeight: 1 }}>
          {s.roe != null ? fmtPct(s.roe) : '—'}
        </div>
        <div style={{ display: 'flex', fontSize: 26, color: dim, marginTop: 14 }}>
          {s.leverage ? 'return on margin' : 'return'}
          {s.pnl != null ? `  ·  ${s.pnl >= 0 ? '+' : '−'}$${Math.abs(s.pnl).toFixed(2)}` : ''}
          {s.move != null && s.leverage && s.leverage > 1 ? `  ·  price ${fmtPct(s.move)}` : ''}
        </div>
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
        <div style={{ display: 'flex' }}>
          {s.entry != null && stat('ENTRY', fmtPx(s.entry))}
          {s.exit != null && stat('EXIT', fmtPx(s.exit))}
          {s.heldMs != null && stat('HELD', fmtHeld(s.heldMs))}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end' }}>
          <div style={{ display: 'flex', fontSize: 30, fontWeight: 800 }}>myjunto<span style={{ color: '#d4a64a' }}>.xyz</span></div>
          <div style={{ display: 'flex', fontSize: 18, color: dim, marginTop: 4 }}>{mandateName.slice(0, 40)}</div>
        </div>
      </div>
    </div>
  ), { width: W, height: H });
  return Buffer.from(await img.arrayBuffer());
}

// Post the close as a card with the usual text as its caption; falls back to
// the plain text message if rendering or the photo upload fails.
export async function notifyClose(mandate: Mandate, trade: any, opts: { exitPrice: number | null; pnl: number | null; closedAt?: string | null; closedQty?: number | null; caption: string }): Promise<void> {
  const chat = mandate.telegram_chat_id || (await getUserTelegramChatId(mandate.user_id));
  if (!chat) return;
  try {
    const s = closeStats(trade, opts.exitPrice, opts.pnl, opts.closedAt, opts.closedQty);
    const caption = s.roe != null ? `${opts.caption}\nReturn on margin <b>${fmtPct(s.roe)}</b>${s.heldMs != null ? ` · held ${fmtHeld(s.heldMs)}` : ''}` : opts.caption;
    await sendTelegramPhoto(chat, await renderCloseCard(s, mandate.name), caption);
  } catch (e) {
    console.error('[close card]', e);
    await sendTelegramMessage(chat, opts.caption).catch(() => {});
  }
}
