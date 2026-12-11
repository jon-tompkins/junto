'use client';

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { TopNav } from '@/components/top-nav';
import { squarify } from '@/lib/treemap';
import { listBaskets } from '@/lib/baskets-client';
import { basketOrders } from '@/lib/trading/basket-orders';
import type { Basket } from '@/lib/baskets';
import { MarketPicker } from '@/components/market-picker';

// "The Book": a super simple Hyperliquid portfolio view — margin / net / gross,
// longs on the left, shorts on the right, + to add to either side.
// Reads any address (all dexes incl. HIP-3). Connect your wallet and enable trading once
// (trade-only agent key kept in this browser, cannot withdraw) to add to or close positions.

import { loadAccount, loadMarkets, connectWallet, approveAgent, getAgentKey, placeOrder, describe, type Acct, type Market, type Pos } from '@/lib/trading/hl-browser';

const usd = (n: number) => `${n < 0 ? '−' : ''}$${Math.round(Math.abs(n)).toLocaleString()}`;
const ratio = (n: number, d: number) => (d ? (n / d).toFixed(2) : '0.00') + 'x';

const sgn = (n: number) => `${n >= 0 ? '+' : '−'}${usd(Math.abs(n))}`;
const pc = (n: number) => (n >= 0 ? 'text-bull' : 'text-bear');

// "xyz:TSLA" → tiny muted "xyz:" + the symbol. The symbol is what matters, so it gets the room:
// the font steps down for long symbols / narrow tiles instead of truncating.
function Ticker({ coin, lvl, w }: { coin: string; lvl: number; w: number }) {
  const i = coin.indexOf(':');
  const prefix = i > 0 ? coin.slice(0, i + 1) : '';
  const base = i > 0 ? coin.slice(i + 1) : coin;
  const room = w / Math.max(base.length, 3); // tile width % per character
  const size = lvl === 3 ? (room >= 7 ? 'text-2xl' : room >= 5 ? 'text-xl' : 'text-lg')
    : lvl === 2 ? (room >= 5 ? 'text-lg' : room >= 3.5 ? 'text-base' : 'text-sm')
    : 'text-[11px]';
  return (
    <span title={coin} className={`min-w-0 font-[var(--font-oswald)] leading-tight whitespace-nowrap overflow-hidden text-ellipsis ${size}`}>
      {prefix && lvl >= 1 && <span className="text-[0.5em] text-parchment/40 align-[0.35em] mr-px">{prefix}</span>}
      {base}
    </span>
  );
}

// Fuel-gauge for long vs short: green arc on the left (long), red on the right (short);
// the needle leans toward whichever side holds more notional.
function BiasGauge({ longPct }: { longPct: number }) {
  const r = 80, cx = 100, cy = 92, k = Math.min(1, Math.max(0, longPct / 100));
  const a = Math.PI * k; // all long → left (π), all short → right (0)
  const nx = cx + (r - 12) * Math.cos(a), ny = cy - (r - 12) * Math.sin(a);
  const arc = (from: number, to: number) => {
    const p = (t: number) => `${cx + r * Math.cos(t)} ${cy - r * Math.sin(t)}`;
    return `M ${p(from)} A ${r} ${r} 0 0 1 ${p(to)}`;
  };
  return (
    <svg viewBox="0 0 200 104" className="w-full max-w-[240px] mx-auto block" role="img" aria-label={`${Math.round(k * 100)}% long, ${Math.round((1 - k) * 100)}% short`}>
      <path d={arc(Math.PI, Math.PI / 2 + 0.03)} fill="none" stroke="rgb(var(--t-bull))" strokeWidth="13" strokeLinecap="round" />
      <path d={arc(Math.PI / 2 - 0.03, 0)} fill="none" stroke="rgb(var(--t-bear))" strokeWidth="13" strokeLinecap="round" />
      <line x1={cx} y1={cy - r - 9} x2={cx} y2={cy - r + 9} stroke="rgb(var(--t-parchment) / 0.35)" strokeWidth="1.5" />
      <line x1={cx} y1={cy} x2={nx} y2={ny} stroke="rgb(var(--t-parchment))" strokeWidth="3" strokeLinecap="round" />
      <circle cx={cx} cy={cy} r="5.5" fill="rgb(var(--t-parchment))" />
      <text x={cx - r} y={cy + 12} textAnchor="middle" fontSize="9" letterSpacing="1" fill="rgb(var(--t-bull))">LONG</text>
      <text x={cx + r} y={cy + 12} textAnchor="middle" fontSize="9" letterSpacing="1" fill="rgb(var(--t-bear))">SHORT</text>
    </svg>
  );
}

function TreeTile({ p, r, onClick }: { p: Pos; r: { x: number; y: number; w: number; h: number }; onClick: (p: Pos) => void }) {
  const up = p.pnl >= 0, area = (r.w * r.h) / 100; // % of the whole box
  const lvl = area >= 12 ? 3 : area >= 4 ? 2 : area >= 1.2 ? 1 : 0;
  return (
    <div
      title={`${p.coin} ${p.spot ? 'spot' : 'perp'} ${usd(p.notional)} · ${up ? '+' : '−'}${usd(Math.abs(p.pnl))}`}
      onClick={() => !p.spot && onClick(p)}
      style={{ left: `${r.x}%`, top: `${r.y}%`, width: `${r.w}%`, height: `${r.h}%` }}
      className={`absolute p-[3px] ${p.spot ? '' : 'cursor-pointer'} group`}
    >
      <div className={`h-full w-full overflow-hidden rounded-[10px] border bg-surface transition ${up ? 'border-bull/30' : 'border-bear/30'} ${p.spot ? '' : 'group-hover:border-brass'} ${lvl >= 2 ? 'p-2.5' : 'p-1'}`}>
        <div className="flex items-baseline justify-between gap-1 min-w-0">
          <Ticker coin={p.coin} lvl={lvl} w={r.w} />
          {lvl >= 2 && r.w >= 30 && <span className="text-xs text-parchment/50 shrink-0"><span title={p.spot ? 'Spot' : 'Perp'} className="mr-1 rounded border border-[rgb(var(--t-bd))] px-1 text-[10px] uppercase">{p.spot ? 's' : 'p'}</span>{p.spot ? '' : `${p.lev.toFixed(p.lev % 1 ? 1 : 0)}x`}</span>}
        </div>
        {lvl >= 2 && <p className={`${lvl === 3 ? 'text-3xl' : 'text-xl'} font-[var(--font-oswald)] mt-0.5`}>{usd(p.notional)}</p>}
        {lvl >= 1 && <p className={`text-[11px] mt-0.5 ${up ? 'text-bull' : 'text-bear'}`}>{up ? '+' : '−'}{usd(Math.abs(p.pnl))}{lvl >= 2 ? ` · ${p.roe >= 0 ? '+' : ''}${p.roe.toFixed(1)}%` : ''}</p>}
        {lvl === 0 && <p className="text-[9px] text-parchment/50 leading-none">{p.spot ? 's' : 'p'}</p>}
      </div>
    </div>
  );
}

// Block area is proportional to position size, within a side and (via height) across sides.
const BOX_W = 100, BOX_H = 120, MAX_H = 440;
// Positions under TAIL_PCT of a side would get tiles thinner than their own padding (unreadable dots
// spilling outside the box), so they roll up into one "Other" tile plus a compact list underneath.
const TAIL_PCT = 0.015;
type Cell = { p: Pos | null; v: number };
function Side({ title, total, side, positions, maxTotal, onAdd, onTile }: { title: string; total: number; side: 'long' | 'short'; positions: Pos[]; maxTotal: number; onAdd: (s: 'long' | 'short') => void; onTile: (p: Pos) => void }) {
  const { rects, tail } = useMemo(() => {
    const sum = positions.reduce((a, p) => a + p.notional, 0);
    let small = sum ? positions.filter((p) => p.notional / sum < TAIL_PCT) : [];
    if (small.length < 2) small = [];
    const cells: Cell[] = positions.filter((p) => !small.includes(p)).map((p) => ({ p, v: p.notional }));
    if (small.length) cells.push({ p: null, v: small.reduce((a, p) => a + p.notional, 0) });
    return { rects: squarify(cells, (c) => c.v, BOX_W, BOX_H), tail: [...small].sort((a, b) => b.notional - a.notional) };
  }, [positions]);
  const h = Math.round(Math.max(150, MAX_H * (maxTotal ? total / maxTotal : 1)));
  const upnl = positions.reduce((a, p) => a + p.pnl, 0);
  const pct = (r: { x: number; y: number; w: number; h: number }) => ({ x: (r.x / BOX_W) * 100, y: (r.y / BOX_H) * 100, w: (r.w / BOX_W) * 100, h: (r.h / BOX_H) * 100 });
  return (
    <section>
      <h2 className="text-2xl font-[var(--font-oswald)] mb-3">
        {title} <span className={`text-base ${side === 'long' ? 'text-bull' : 'text-bear'}`}>({usd(total)})</span>
        <span className={`ml-2 text-xs ${pc(upnl)}`}>{sgn(upnl)} uPnL</span>
      </h2>
      <div className="rounded-[22px] border border-[rgb(var(--t-bd))] p-2">
        {rects.length ? (
          <div className="relative w-full overflow-hidden" style={{ height: h }}>
            {rects.map((r) => r.item.p
              ? <TreeTile key={r.item.p.coin + (r.item.p.spot ? ':s' : ':p')} p={r.item.p} r={pct(r)} onClick={onTile} />
              : (() => { const q = pct(r); return (
                <div key="__other" title={`${tail.length} smaller positions · ${usd(r.item.v)}`} style={{ left: `${q.x}%`, top: `${q.y}%`, width: `${q.w}%`, height: `${q.h}%` }} className="absolute p-[3px]">
                  <div className="h-full w-full overflow-hidden rounded-[10px] border border-dashed border-[rgb(var(--t-bd))] bg-surface p-1 flex flex-col justify-center items-center text-center">
                    <span className="text-[11px] leading-tight text-parchment/70">+{tail.length}</span>
                  </div>
                </div>); })())}
          </div>
        ) : <p className="text-sm text-parchment/50 p-3">No {side} positions.</p>}
        {tail.length > 0 && (
          <div className="mt-2 px-1">
            <p className="text-[11px] uppercase tracking-wider text-parchment/40 mb-1.5">{tail.length} smaller · {usd(tail.reduce((a, p) => a + p.notional, 0))}</p>
            <div className="flex flex-wrap gap-1.5">
              {tail.map((p) => (
                <button key={p.coin + (p.spot ? ':s' : ':p')} type="button" disabled={p.spot} onClick={() => onTile(p)}
                  className={`rounded-full border px-2.5 py-1 text-[11px] leading-none bg-surface ${p.pnl >= 0 ? 'border-bull/30' : 'border-bear/30'} ${p.spot ? 'cursor-default' : 'hover:border-brass'}`}>
                  <span className="text-parchment">{p.coin}</span> <span className="text-parchment/60">{usd(p.notional)}</span> <span className={pc(p.pnl)}>{sgn(p.pnl)}</span>
                </button>
              ))}
            </div>
          </div>
        )}
        <button onClick={() => onAdd(side)} className="mt-2 w-full rounded-[14px] border border-dashed border-[rgb(var(--t-bd))] py-3 text-xl text-parchment/60 hover:text-brass hover:border-brass transition" aria-label={`Add to ${side}`}>+</button>
      </div>
    </section>
  );
}

function Book() {
  const sp = useSearchParams();
  const [addr, setAddr] = useState('');
  const [input, setInput] = useState('');
  const [acct, setAcct] = useState<Acct | null>(null);
  const [err, setErr] = useState('');
  const [ticket, setTicket] = useState<null | { mode: 'add'; side: 'long' | 'short' } | { mode: 'close'; pos: Pos }>(null);
  const [coin, setCoin] = useState('');
  const [size, setSize] = useState('');
  const [lev, setLev] = useState('3');
  const [markets, setMarkets] = useState<Market[]>([]);
  const [baskets, setBaskets] = useState<Basket[]>([]);
  const [basket, setBasket] = useState<Basket | null>(null);
  const [wallet, setWallet] = useState('');
  const [armed, setArmed] = useState(false); // confirm step
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const canTrade = Boolean(wallet && addr && wallet.toLowerCase() === addr.toLowerCase() && getAgentKey(addr));
  const openAdd = (side: 'long' | 'short') => { setTicket({ mode: 'add', side }); setBasket(null); setArmed(false); setMsg(''); };
  const openClose = (pos: Pos) => { setTicket({ mode: 'close', pos }); setArmed(false); setMsg(''); };
  useEffect(() => { loadMarkets().then(setMarkets).catch(() => {}); }, []);
  useEffect(() => { listBaskets(addr || undefined).then((r) => setBaskets([...r.mine, ...r.public])).catch(() => {}); }, [addr]);

  useEffect(() => {
    const a = sp.get('address') || (typeof window !== 'undefined' ? localStorage.getItem('book_addr') : '') || '';
    if (a) { setAddr(a); setInput(a); }
  }, [sp]);

  const refresh = useCallback(async () => {
    if (!/^0x[0-9a-fA-F]{40}$/.test(addr)) return;
    try { setErr(''); setAcct(await loadAccount(addr)); localStorage.setItem('book_addr', addr); } catch (e: any) { setErr(e.message); }
  }, [addr]);
  useEffect(() => { refresh(); const t = setInterval(refresh, 15000); return () => clearInterval(t); }, [refresh]);

  const t = useMemo(() => {
    const longs = acct?.positions.filter((p) => p.side === 'long') ?? [], shorts = acct?.positions.filter((p) => p.side === 'short') ?? [];
    const L = longs.reduce((s, p) => s + p.notional, 0), S = shorts.reduce((s, p) => s + p.notional, 0);
    return { longs, shorts, L, S, net: L - S, gross: L + S, upnl: (acct?.positions ?? []).reduce((a, p) => a + p.pnl, 0) };
  }, [acct]);

  return (
    <main className="skin-folio min-h-screen bg-ink text-parchment">
      <TopNav />
      <div className="container mx-auto px-4 py-8 max-w-4xl">
        <Link href="/trade" className="text-parchment/60 hover:text-parchment/80 text-sm">← Trade</Link>
        <h1 className="text-4xl mt-2 mb-1">The Book</h1>
        <p className="text-parchment/60 text-sm mb-5">Your Hyperliquid portfolio at a glance. Long, short, net and gross. <Link href="/trade/basket" className="underline">Baskets →</Link></p>

        <div className="flex flex-wrap items-center gap-2 mb-3 text-sm">
          {!wallet ? (
            <button onClick={async () => { try { const w = await connectWallet(); setWallet(w); setAddr(w); setInput(w); } catch (e: any) { setErr(e.message); } }} className="rounded-full border border-[rgb(var(--t-bd))] px-4 py-1.5 hover:border-brass transition">Connect wallet to trade</button>
          ) : canTrade ? (
            <span className="text-bull">● Trading enabled for {wallet.slice(0, 6)}…{wallet.slice(-4)}</span>
          ) : wallet.toLowerCase() === addr.toLowerCase() ? (
            <button disabled={busy} onClick={async () => { setBusy(true); try { await approveAgent(wallet); setMsg('Trading enabled.'); } catch (e: any) { setErr(e.message); } setBusy(false); }} className="rounded-full bg-parchment text-ink px-4 py-1.5">{busy ? 'Waiting for signature…' : 'Enable trading (one signature)'}</button>
          ) : (
            <span className="text-parchment/60">Viewing a different wallet. Trading is off.</span>
          )}
          {msg && <span className="text-parchment/70">{msg}</span>}
        </div>
        <form onSubmit={(e) => { e.preventDefault(); setAddr(input.trim()); }} className="flex gap-2 mb-6">
          <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Hyperliquid wallet address (0x…)" className="flex-1 min-w-0 rounded-full border border-[rgb(var(--t-bd))] bg-surface px-4 py-2 text-sm font-mono" />
          <button className="rounded-full bg-parchment text-ink px-5 py-2 text-sm">View</button>
        </form>

        <details className="mb-6 rounded-2xl border border-[rgb(var(--t-bd))] px-4 py-3 text-sm text-parchment/70">
          <summary className="cursor-pointer text-parchment/90">How to connect and trade</summary>
          <ol className="list-decimal pl-5 mt-3 space-y-1.5">
            <li>Use a desktop browser with MetaMask (or another browser wallet) holding the wallet you use on Hyperliquid. Use a low-value test wallet first.</li>
            <li>Make sure the wallet has USDC deposited on Hyperliquid (hyperliquid.xyz → Deposit). HIP-3 markets may need collateral in that market&apos;s dex.</li>
            <li>Click <b>Connect wallet to trade</b> and approve the connection. Your book loads automatically.</li>
            <li>Click <b>Enable trading</b> and sign once. This approves a trade-only key that can place orders but can never withdraw. It is stored in this browser only; clearing site data removes it.</li>
            <li>Tap <b>+</b> on Long or Short, pick a market (e.g. BTC or xyz:TSLA), enter the margin you want to use, slide leverage to set the position size, then Review and Confirm. Tap any position tile to close it.</li>
            <li>Start tiny (about $10). Orders are IOC limits with a 3% slippage cap; if nothing fills you will see a message and nothing is left resting.</li>
          </ol>
        </details>

        {err && <p className="text-bear text-sm mb-4">{err}</p>}
        {!acct && !err && <p className="text-parchment/50 text-sm">Enter a wallet address to see its book. Read-only, nothing is signed.</p>}

        {acct && (
          <>
            <div className="rounded-[22px] border border-[rgb(var(--t-bd))] bg-surface p-5 mb-6 grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div><p className="text-xs uppercase tracking-wider text-parchment/50">Margin</p><p className="text-3xl font-[var(--font-oswald)]">{usd(acct.equity)}</p><p className="text-xs text-parchment/50 mt-0.5">{acct.unified ? `spot USDC (perp margin included)` : `perp ${usd(acct.perpEquity)} + spot USDC ${usd(acct.spotUsdc)}`}</p><p className="text-xs text-parchment/70 mt-0.5">Free margin <b>{usd(acct.free)}</b> <span className="text-parchment/40">({usd(acct.equity - acct.free)} in use)</span></p></div>
              <div><p className="text-xs uppercase tracking-wider text-parchment/50">Net</p><p className="text-3xl font-[var(--font-oswald)]">{usd(t.net)} <span className="text-sm text-parchment/50">({ratio(t.net, acct.equity)})</span></p></div>
              <div><p className="text-xs uppercase tracking-wider text-parchment/50">Gross</p><p className="text-3xl font-[var(--font-oswald)]">{usd(t.gross)} <span className="text-sm text-parchment/50">({ratio(t.gross, acct.equity)})</span></p></div>
              <div className="sm:col-span-3 border-t border-[rgb(var(--t-bd))] pt-3 flex flex-wrap gap-x-6 gap-y-1 text-sm">
                <span><span className="text-parchment/50">Unrealized </span><span className={pc(t.upnl)}>{sgn(t.upnl)}</span></span>
                {([['day', '24h'], ['week', '7d'], ['month', '30d'], ['allTime', 'All time']] as const).map(([k, l]) => acct.pnl[k] !== undefined && <span key={k}><span className="text-parchment/50">{l} </span><span className={pc(acct.pnl[k])}>{sgn(acct.pnl[k])}</span></span>)}
                <span className="text-parchment/40 text-xs self-center">perp P&amp;L incl. realized</span>
              </div>
            </div>
            {(() => {
              const gl = t.gross ? (t.L / t.gross) * 100 : 50;
              const lev = acct.equity ? t.gross / acct.equity : 0, netLev = acct.equity ? t.net / acct.equity : 0;
              const scale = Math.max(3, Math.ceil(lev));
              const tone = lev < 1 ? 'bg-bull' : lev < 2 ? 'bg-brass' : 'bg-bear';
              const bias = Math.abs(netLev) < 0.1 ? 'Roughly hedged' : netLev > 0 ? `Net long ${netLev.toFixed(2)}x` : `Net short ${Math.abs(netLev).toFixed(2)}x`;
              return (
                <div className="rounded-[22px] border border-[rgb(var(--t-bd))] bg-surface p-5 mb-6 grid sm:grid-cols-2 gap-6 sm:items-center">
                  <div>
                    <div className="flex justify-between text-xs uppercase tracking-wider text-parchment/50 mb-2"><span className="text-bull">Long {gl.toFixed(0)}%</span><span className="text-bear">{(100 - gl).toFixed(0)}% Short</span></div>
                    <BiasGauge longPct={gl} />
                    <p className="text-sm mt-2 text-center">{bias} <span className="text-parchment/50">· {usd(t.L)} long vs {usd(t.S)} short</span></p>
                  </div>
                  <div>
                    <div className="flex justify-between text-xs uppercase tracking-wider text-parchment/50 mb-2"><span>Portfolio leverage</span><span className="text-parchment text-sm normal-case">{lev.toFixed(2)}x gross</span></div>
                    <div className="relative h-3 rounded-full bg-parchment/10">
                      <div className={`h-full rounded-full ${tone}`} style={{ width: `${Math.min(100, (lev / scale) * 100)}%` }} />
                      {Array.from({ length: scale - 1 }, (_, i) => <div key={i} className="absolute top-0 h-full w-px bg-parchment/30" style={{ left: `${((i + 1) / scale) * 100}%` }} />)}
                    </div>
                    <div className="flex justify-between text-[10px] text-parchment/40 mt-1"><span>0x</span>{Array.from({ length: scale - 1 }, (_, i) => <span key={i}>{i + 1}x</span>)}<span>{scale}x</span></div>
                  </div>
                </div>
              );
            })()}
            <div className="grid md:grid-cols-2 gap-5">
              <Side title="Long" total={t.L} maxTotal={Math.max(t.L, t.S)} side="long" positions={t.longs} onAdd={openAdd} onTile={openClose} />
              <Side title="Short" total={t.S} maxTotal={Math.max(t.L, t.S)} side="short" positions={t.shorts} onAdd={openAdd} onTile={openClose} />
            </div>
          </>
        )}

        {ticket && acct && (() => {
          const closing = ticket.mode === 'close';
          const m = markets.find((x) => x.name === (closing ? ticket.pos.coin : coin));
          const isBuy = closing ? ticket.pos.side === 'short' : ticket.side === 'long';
          const bo = !closing && basket ? basketOrders(basket, markets, Number(size) || 0, 1, false) : null;
          const maxLev = bo ? bo.maxLev : m?.maxLeverage ?? 20;
          const levN = Math.min(Math.max(Math.round(Number(lev)) || 1, 1), maxLev);
          const marginN = Number(size);
          const usdN = marginN * levN; // position size = margin x leverage
          const dir = isBuy ? 1 : -1;
          const flip = !closing && ticket.mode === 'add' && ticket.side === 'short';
          const bx = !closing && basket ? basketOrders(basket, markets, marginN, levN, flip) : null;
          const intent = bx ? null : m ? (closing
            ? { market: m, isBuy, sizeCoins: Math.abs(ticket.pos.szi), reduceOnly: true }
            : { market: m, isBuy, usd: usdN, leverage: levN }) : null;
          const ok = bx ? Boolean(bx.orders.length && bx.missing.length === 0 && usdN > 0 && marginN <= acct.free) : Boolean(intent && (closing || (usdN > 0 && marginN <= acct.free)));
          const sideTxt = closing ? `Close ${ticket.pos.coin} ${ticket.pos.side}` : `Add to ${ticket.side}`;
          return (
            <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50" onClick={() => setTicket(null)}>
              <div className="w-full sm:w-[400px] rounded-t-[22px] sm:rounded-[22px] bg-surface border border-[rgb(var(--t-bd))] p-5" onClick={(e) => e.stopPropagation()}>
                <h3 className="text-2xl mb-3">{sideTxt}</h3>
                {!closing && (
                  <>
                    <div className="mb-2"><MarketPicker markets={markets} baskets={baskets} onPickBasket={(b) => { setBasket(b); setCoin(`★ ${b.symbol}`); setArmed(false); }} value={coin} onChange={(v) => { setCoin(v); setBasket(null); setArmed(false); }} placeholder="Search markets (BTC, bb, tsla…)" className="w-full rounded-full border border-[rgb(var(--t-bd))] bg-ink px-4 py-2 text-sm" /></div>
                    <input value={size} onChange={(e) => { setSize(e.target.value); setArmed(false); }} placeholder="Margin in USD" inputMode="decimal" className="w-full rounded-full border border-[rgb(var(--t-bd))] bg-ink px-4 py-2 text-sm mb-3" />
                    <div className="mb-2">
                      <div className="flex justify-between text-xs text-parchment/60 mb-1"><span>Leverage</span><span className="text-sm text-parchment">{levN}x</span></div>
                      <input type="range" min={1} max={maxLev} step={1} value={levN} onChange={(e) => { setLev(e.target.value); setArmed(false); }} aria-label="Leverage" className="w-full accent-[rgb(var(--t-brass,200_160_90))]" />
                      <div className="flex justify-between text-[10px] text-parchment/40"><span>1x</span><span>{maxLev}x</span></div>
                    </div>
                    {coin && !m && !basket && <p className="text-xs text-bear mb-2">Unknown market.</p>}
                    {bx && (
                      <div className="mb-2 text-xs text-parchment/70">
                        {basket?.description && <p className="mb-1 text-parchment/50">{basket.description}</p>}
                        {flip && <p className="mb-1 text-brass">Short side: every leg is inverted.</p>}
                        {bx.legs.map((x) => <div key={x.leg.market} className="flex justify-between"><span>{x.isBuy ? 'Buy' : 'Sell'} {x.leg.market} <span className="text-parchment/40">{x.leg.weight}%</span></span><span>{usd(x.usd)}</span></div>)}
                        {bx.missing.length > 0 && <p className="text-bear mt-1">Unavailable now: {bx.missing.join(', ')}</p>}
                        {bx.small.length > 0 && <p className="text-bear mt-1">Below the $10 minimum: {bx.small.join(', ')}. Increase margin or leverage.</p>}
                      </div>
                    )}
                    <p className={`text-xs mb-2 ${marginN > acct.free ? 'text-bear' : 'text-parchment/50'}`}>Free margin {usd(acct.free)}{marginN > acct.free ? ' — margin exceeds what is available' : ''} <button type="button" className="underline ml-1" onClick={() => { setSize(String(Math.floor(acct.free))); setArmed(false); }}>Max</button></p>
                    {(m || bx) && usdN > 0 && (
                      <div className="mb-3">
                        <p className="text-sm">Position size <b>{usd(usdN)}</b> <span className="text-parchment/50">({usd(marginN)} margin × {levN})</span></p>
                        <p className="text-[11px] text-parchment/50 mt-1 leading-relaxed">
                          Net {(bx ? bx.net : dir * usdN) >= 0 ? '+' : '−'}{usd(Math.abs(bx ? bx.net : dir * usdN))} → {usd(t.net + (bx ? bx.net : dir * usdN))} ({ratio(t.net + (bx ? bx.net : dir * usdN), acct.equity)})<br />
                          Gross +{usd(usdN)} → {usd(t.gross + usdN)} ({ratio(t.gross + usdN, acct.equity)}){m?.onlyIsolated ? ' · isolated margin' : ''}
                        </p>
                      </div>
                    )}
                  </>
                )}
                {closing && m && <p className="text-sm text-parchment/70 mb-3">Closes the whole position at market (reduce-only).</p>}
                {armed && bx && <p className="whitespace-pre-line text-xs rounded-xl border border-brass/40 bg-brass/10 p-3 mb-3">{bx.orders.map((o) => describe(o)).join('\n')}</p>}
                {armed && intent && <p className="text-xs rounded-xl border border-brass/40 bg-brass/10 p-3 mb-3">{describe(intent)}</p>}
                {msg && <p className="text-xs text-parchment/70 mb-3">{msg}</p>}
                <button
                  disabled={!ok || !canTrade || busy}
                  onClick={async () => {
                    if (!armed) { setArmed(true); setMsg(''); return; }
                    if (!intent && !bx) return;
                    setBusy(true);
                    try {
                      if (bx) {
                        const log: string[] = [];
                        for (const o of bx.orders) { try { log.push(`${o.market.name}: ${await placeOrder(addr, o)}`); } catch (e: any) { log.push(`${o.market.name} FAILED: ${e.message}`); } }
                        setMsg(log.join(' · ')); setArmed(false); setTicket(null); setSize(''); setBasket(null); refresh(); setTimeout(refresh, 2500); setBusy(false); return;
                      }
                      if (!intent) return; setMsg(await placeOrder(addr, intent)); setArmed(false); setTicket(null); setSize(''); refresh(); setTimeout(refresh, 2500); } catch (e: any) { setMsg(`Failed: ${e.message}`); }
                    setBusy(false);
                  }}
                  className={`w-full rounded-full py-2 text-sm ${ok && canTrade && !busy ? 'bg-parchment text-ink' : 'bg-parchment/20 text-parchment/50 cursor-not-allowed'}`}
                >
                  {!canTrade ? 'Connect your wallet and enable trading first' : busy ? 'Sending…' : armed ? 'Confirm order' : 'Review order'}
                </button>
              </div>
            </div>
          );
        })()}
      </div>
    </main>
  );
}

export default function BookPage() {
  return <Suspense fallback={null}><Book /></Suspense>;
}
