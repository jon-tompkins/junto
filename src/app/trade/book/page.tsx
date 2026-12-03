'use client';

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { TopNav } from '@/components/top-nav';

// "The Book": a super simple Hyperliquid portfolio view — margin / net / gross,
// longs on the left, shorts on the right, + to add to either side.
// Read-only for now: it reads public clearinghouse state for any address.
// Order entry is previewed but not wired to signing yet (next step).

const HL = 'https://api.hyperliquid.xyz/info';

interface Pos { coin: string; side: 'long' | 'short'; notional: number; lev: number; pnl: number; roe: number; entry: number }
interface Acct { equity: number; margin: number; positions: Pos[] }

async function load(addr: string): Promise<Acct> {
  const r = await fetch(HL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'clearinghouseState', user: addr }) });
  if (!r.ok) throw new Error(`Hyperliquid ${r.status}`);
  const j = await r.json();
  const positions: Pos[] = (j.assetPositions ?? []).map((a: any) => {
    const p = a.position, szi = Number(p.szi);
    return {
      coin: p.coin, side: szi >= 0 ? 'long' : 'short', notional: Math.abs(Number(p.positionValue)),
      lev: Number(p.leverage?.value ?? 1), pnl: Number(p.unrealizedPnl), roe: Number(p.returnOnEquity) * 100, entry: Number(p.entryPx),
    } as Pos;
  }).filter((p: Pos) => p.notional > 0);
  return { equity: Number(j.marginSummary?.accountValue ?? 0), margin: Number(j.marginSummary?.totalMarginUsed ?? 0), positions };
}

const usd = (n: number) => `$${Math.round(n).toLocaleString()}`;
const ratio = (n: number, d: number) => (d ? (n / d).toFixed(2) : '0.00') + 'x';

function Tile({ p, big }: { p: Pos; big?: boolean }) {
  const up = p.pnl >= 0;
  return (
    <div className={`rounded-[18px] border border-[rgb(var(--t-bd))] bg-surface ${big ? 'p-5' : 'p-3'}`}>
      <div className="flex items-baseline justify-between gap-2">
        <span className={`font-[var(--font-oswald)] ${big ? 'text-2xl' : 'text-lg'}`}>{p.coin}</span>
        <span className="text-xs text-parchment/50">{p.lev.toFixed(p.lev % 1 ? 1 : 0)}x</span>
      </div>
      <p className={`${big ? 'text-3xl' : 'text-xl'} font-[var(--font-oswald)] mt-1`}>{usd(p.notional)}</p>
      <p className={`text-xs mt-1 ${up ? 'text-bull' : 'text-bear'}`}>{up ? '+' : '−'}{usd(Math.abs(p.pnl))} · {p.roe >= 0 ? '+' : ''}{p.roe.toFixed(1)}%</p>
    </div>
  );
}

function Side({ title, total, side, positions, onAdd }: { title: string; total: number; side: 'long' | 'short'; positions: Pos[]; onAdd: (s: 'long' | 'short') => void }) {
  const [top, ...all] = [...positions].sort((a, b) => b.notional - a.notional);
  const rest = all.slice(0, 8), hidden = all.length - rest.length;
  return (
    <section>
      <h2 className="text-2xl font-[var(--font-oswald)] mb-3">
        {title} <span className={`text-base ${side === 'long' ? 'text-bull' : 'text-bear'}`}>({usd(total)})</span>
      </h2>
      <div className="rounded-[22px] border border-[rgb(var(--t-bd))] p-3 space-y-3 min-h-[200px]">
        {top ? <Tile p={top} big /> : <p className="text-sm text-parchment/50 p-3">No {side} positions.</p>}
        {hidden > 0 && <p className="text-xs text-parchment/50 px-1">+{hidden} smaller positions</p>}
        {rest.length > 0 && <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">{rest.map((p) => <Tile key={p.coin} p={p} />)}</div>}
        <button onClick={() => onAdd(side)} className="w-full rounded-[14px] border border-dashed border-[rgb(var(--t-bd))] py-3 text-xl text-parchment/60 hover:text-brass hover:border-brass transition" aria-label={`Add to ${side}`}>+</button>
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
  const [ticket, setTicket] = useState<null | 'long' | 'short'>(null);
  const [coin, setCoin] = useState('');
  const [size, setSize] = useState('');

  useEffect(() => {
    const a = sp.get('address') || (typeof window !== 'undefined' ? localStorage.getItem('book_addr') : '') || '';
    if (a) { setAddr(a); setInput(a); }
  }, [sp]);

  const refresh = useCallback(async () => {
    if (!/^0x[0-9a-fA-F]{40}$/.test(addr)) return;
    try { setErr(''); setAcct(await load(addr)); localStorage.setItem('book_addr', addr); } catch (e: any) { setErr(e.message); }
  }, [addr]);
  useEffect(() => { refresh(); const t = setInterval(refresh, 15000); return () => clearInterval(t); }, [refresh]);

  const t = useMemo(() => {
    const longs = acct?.positions.filter((p) => p.side === 'long') ?? [], shorts = acct?.positions.filter((p) => p.side === 'short') ?? [];
    const L = longs.reduce((s, p) => s + p.notional, 0), S = shorts.reduce((s, p) => s + p.notional, 0);
    return { longs, shorts, L, S, net: L - S, gross: L + S };
  }, [acct]);

  return (
    <main className="skin-folio min-h-screen bg-ink text-parchment">
      <TopNav />
      <div className="container mx-auto px-4 py-8 max-w-4xl">
        <Link href="/trade" className="text-parchment/60 hover:text-parchment/80 text-sm">← Trade</Link>
        <h1 className="text-4xl mt-2 mb-1">The Book</h1>
        <p className="text-parchment/60 text-sm mb-5">Your Hyperliquid portfolio at a glance. Long, short, net and gross.</p>

        <form onSubmit={(e) => { e.preventDefault(); setAddr(input.trim()); }} className="flex gap-2 mb-6">
          <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Hyperliquid wallet address (0x…)" className="flex-1 min-w-0 rounded-full border border-[rgb(var(--t-bd))] bg-surface px-4 py-2 text-sm font-mono" />
          <button className="rounded-full bg-parchment text-ink px-5 py-2 text-sm">View</button>
        </form>

        {err && <p className="text-bear text-sm mb-4">{err}</p>}
        {!acct && !err && <p className="text-parchment/50 text-sm">Enter a wallet address to see its book. Read-only, nothing is signed.</p>}

        {acct && (
          <>
            <div className="rounded-[22px] border border-[rgb(var(--t-bd))] bg-surface p-5 mb-6 grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div><p className="text-xs uppercase tracking-wider text-parchment/50">Margin</p><p className="text-3xl font-[var(--font-oswald)]">{usd(acct.equity)}</p></div>
              <div><p className="text-xs uppercase tracking-wider text-parchment/50">Net</p><p className="text-3xl font-[var(--font-oswald)]">{usd(t.net)} <span className="text-sm text-parchment/50">({ratio(t.net, acct.equity)})</span></p></div>
              <div><p className="text-xs uppercase tracking-wider text-parchment/50">Gross</p><p className="text-3xl font-[var(--font-oswald)]">{usd(t.gross)} <span className="text-sm text-parchment/50">({ratio(t.gross, acct.equity)})</span></p></div>
            </div>
            <div className="grid md:grid-cols-2 gap-5">
              <Side title="Long" total={t.L} side="long" positions={t.longs} onAdd={setTicket} />
              <Side title="Short" total={t.S} side="short" positions={t.shorts} onAdd={setTicket} />
            </div>
          </>
        )}

        {ticket && (
          <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50" onClick={() => setTicket(null)}>
            <div className="w-full sm:w-[380px] rounded-t-[22px] sm:rounded-[22px] bg-surface border border-[rgb(var(--t-bd))] p-5" onClick={(e) => e.stopPropagation()}>
              <h3 className="text-2xl mb-3">Add to {ticket}</h3>
              <input value={coin} onChange={(e) => setCoin(e.target.value.toUpperCase())} placeholder="Coin (BTC, ETH…)" className="w-full rounded-full border border-[rgb(var(--t-bd))] bg-ink px-4 py-2 text-sm mb-2" />
              <input value={size} onChange={(e) => setSize(e.target.value)} placeholder="Size in USD" inputMode="decimal" className="w-full rounded-full border border-[rgb(var(--t-bd))] bg-ink px-4 py-2 text-sm mb-3" />
              {coin && Number(size) > 0 && acct && (
                <p className="text-xs text-parchment/60 mb-3">
                  After: {ticket === 'long' ? 'long' : 'short'} +{usd(Number(size))} · net {usd(t.net + (ticket === 'long' ? 1 : -1) * Number(size))} · gross {usd(t.gross + Number(size))} ({ratio(t.gross + Number(size), acct.equity)})
                </p>
              )}
              <button disabled className="w-full rounded-full bg-parchment/20 text-parchment/50 py-2 text-sm cursor-not-allowed">Order entry coming next, preview only</button>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}

export default function BookPage() {
  return <Suspense fallback={null}><Book /></Suspense>;
}
