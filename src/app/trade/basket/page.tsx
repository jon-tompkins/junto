'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { TopNav } from '@/components/top-nav';
import { loadAccount, loadMarkets, connectWallet, getAgentKey, placeOrder, describe, type Acct, type Market, type OrderIntent } from '@/lib/trading/hl-browser';

// BYOB — build your own basket. Pick legs + target weights + a rebalance threshold.
// Drift is measured per leg vs target share of the basket. "Rebalance" trims overweight
// legs and tops up underweight ones (reduce-only for trims). Runs from this browser with
// the trade-only agent key; baskets are stored locally. Automatic rebalancing only runs
// while this tab is open and the opt-in toggle is on.

interface Leg { coin: string; weight: number }
interface Basket { id: string; name: string; side: 'long' | 'short'; usd: number; /* usd = margin; position = usd x lev */ lev: number; threshold: number; legs: Leg[]; auto?: boolean }

const KEY = 'byob_baskets';
const usd = (n: number) => `$${Math.round(n).toLocaleString()}`;
const MIN_ORDER = 10;

export default function BasketPage() {
  const [wallet, setWallet] = useState('');
  const [acct, setAcct] = useState<Acct | null>(null);
  const [markets, setMarkets] = useState<Market[]>([]);
  const [baskets, setBaskets] = useState<Basket[]>([]);
  const [draft, setDraft] = useState<Basket | null>(null);
  const [plan, setPlan] = useState<{ id: string; orders: OrderIntent[] } | null>(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => { try { setBaskets(JSON.parse(localStorage.getItem(KEY) || '[]')); } catch {} loadMarkets().then(setMarkets).catch(() => {}); }, []);
  const save = (b: Basket[]) => { setBaskets(b); localStorage.setItem(KEY, JSON.stringify(b)); };
  const trading = !!wallet && !!getAgentKey(wallet);

  const refresh = useCallback(async () => { if (wallet) try { setAcct(await loadAccount(wallet)); } catch (e: any) { setMsg(e.message); } }, [wallet]);
  useEffect(() => { refresh(); const t = setInterval(refresh, 15000); return () => clearInterval(t); }, [refresh]);

  const byName = useMemo(() => new Map(markets.map((m) => [m.name.toLowerCase(), m])), [markets]);

  // per-leg status
  function status(b: Basket) {
    const tw = b.legs.reduce((s, l) => s + l.weight, 0) || 1;
    const cur = b.legs.map((l) => acct?.positions.find((p) => p.coin.toLowerCase() === l.coin.toLowerCase() && p.side === b.side && !p.spot)?.notional ?? 0);
    const total = cur.reduce((s, x) => s + x, 0);
    const rows = b.legs.map((l, i) => {
      const target = l.weight / tw;
      const actual = total ? cur[i] / total : 0;
      const drift = target ? Math.abs(actual - target) / target : 0;
      return { ...l, target, actual, value: cur[i], drift };
    });
    const maxDrift = total ? Math.max(...rows.map((r) => r.drift)) : 0;
    return { rows, total, maxDrift, tw };
  }

  // orders to bring the basket to target. base = current value if held, else configured size
  function buildOrders(b: Basket): OrderIntent[] {
    const { rows, total } = status(b);
    const base = total > 0 ? total : b.usd * b.lev;
    const out: OrderIntent[] = [];
    for (const r of rows) {
      const m = byName.get(r.coin.toLowerCase());
      if (!m) continue;
      const delta = base * r.target - r.value;
      if (Math.abs(delta) < MIN_ORDER) continue;
      const add = delta > 0;
      out.push({ market: m, isBuy: b.side === 'long' ? add : !add, usd: Math.abs(delta), reduceOnly: !add, leverage: add ? b.lev : undefined });
    }
    return out.sort((a, c) => Number(!!c.reduceOnly) - Number(!!a.reduceOnly)); // trims first
  }

  async function run(id: string, orders: OrderIntent[]) {
    setBusy(true); const log: string[] = [];
    for (const o of orders) { try { log.push(await placeOrder(wallet, o)); } catch (e: any) { log.push(`FAILED ${o.market.name}: ${e.message}`); } }
    setMsg(log.join(' · ')); setPlan(null); setBusy(false); setTimeout(refresh, 2500);
  }

  // opt-in auto rebalance while tab is open
  useEffect(() => {
    if (!trading || busy || plan || !acct) return;
    for (const b of baskets) {
      if (!b.auto) continue;
      const s = status(b);
      if (s.total > 0 && s.maxDrift * 100 >= b.threshold) { run(b.id, buildOrders(b)); break; }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [acct]);

  const newDraft = (): Basket => ({ id: String(Date.now()), name: 'My basket', side: 'long', usd: 200, lev: 2, threshold: 20, legs: [{ coin: 'BTC', weight: 50 }, { coin: 'ETH', weight: 50 }] });
  const maxLevDraft = draft ? Math.max(1, Math.min(50, ...draft.legs.map((l) => byName.get(l.coin.toLowerCase())?.maxLeverage ?? 50))) : 1;
  const dLegsOk = draft && draft.legs.length > 0 && draft.legs.every((l) => byName.has(l.coin.toLowerCase()) && l.weight > 0);

  return (
    <div className="skin-folio min-h-screen bg-ink text-parchment">
      <TopNav />
      <div className="container mx-auto px-4 py-8 max-w-4xl">
        <Link href="/trade/book" className="text-parchment/60 hover:text-parchment/80 text-sm">← The Book</Link>
        <h1 className="text-4xl mt-2 mb-1">Baskets</h1>
        <p className="text-parchment/60 text-sm mb-5">Build your own basket: pick assets and target weights, set how far it can drift, and rebalance back to target.</p>

        <div className="flex flex-wrap items-center gap-2 mb-5 text-sm">
          {!wallet ? <button onClick={async () => { try { setWallet(await connectWallet()); } catch (e: any) { setMsg(e.message); } }} className="rounded-full border border-[rgb(var(--t-bd))] px-4 py-1.5 hover:border-brass transition">Connect wallet</button>
            : trading ? <span className="text-bull">● Trading enabled for {wallet.slice(0, 6)}…{wallet.slice(-4)}</span>
            : <span className="text-parchment/60">Enable trading on <Link className="underline" href="/trade/book">The Book</Link> first (one signature), then come back.</span>}
          <Link href="/trade/book" className="text-parchment/50">Book</Link><button onClick={() => setDraft(newDraft())} className="rounded-full bg-parchment text-ink px-4 py-1.5 ml-auto">+ New basket</button>
        </div>
        {msg && <p className="text-xs text-parchment/70 mb-4 break-words">{msg}</p>}

        {draft && (
          <div className="rounded-[18px] border border-[rgb(var(--t-bd))] p-5 mb-6 text-sm space-y-3">
            <div className="flex flex-wrap gap-2">
              <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} className="rounded-full border border-[rgb(var(--t-bd))] bg-surface px-4 py-2" />
              <select value={draft.side} onChange={(e) => setDraft({ ...draft, side: e.target.value as any })} className="rounded-full border border-[rgb(var(--t-bd))] bg-surface px-4 py-2"><option value="long">Long basket</option><option value="short">Short basket</option></select>
            </div>
            <div className="flex flex-wrap gap-3 items-center">
              <label>Margin $<input type="number" value={draft.usd} onChange={(e) => setDraft({ ...draft, usd: +e.target.value })} className="ml-1 w-24 rounded-full border border-[rgb(var(--t-bd))] bg-surface px-3 py-1.5" /></label>
              <label className="flex items-center gap-2">Leverage <input type="range" min={1} max={maxLevDraft} step={1} value={Math.min(draft.lev, maxLevDraft)} onChange={(e) => setDraft({ ...draft, lev: +e.target.value })} /><b>{Math.min(draft.lev, maxLevDraft)}x</b><span className="text-parchment/50">= {usd(draft.usd * Math.min(draft.lev, maxLevDraft))} position</span></label>
              <label>Rebalance at drift<input type="number" value={draft.threshold} onChange={(e) => setDraft({ ...draft, threshold: +e.target.value })} className="ml-1 w-16 rounded-full border border-[rgb(var(--t-bd))] bg-surface px-3 py-1.5" />%</label>
            </div>
            <datalist id="byob-markets">{markets.map((m) => <option key={m.name} value={m.name} />)}</datalist>
            {draft.legs.map((l, i) => (
              <div key={i} className="flex gap-2 items-center">
                <input list="byob-markets" value={l.coin} onChange={(e) => setDraft({ ...draft, legs: draft.legs.map((x, j) => j === i ? { ...x, coin: e.target.value } : x) })} placeholder="Market" className="rounded-full border border-[rgb(var(--t-bd))] bg-surface px-4 py-2 w-40" />
                <input type="number" value={l.weight} onChange={(e) => setDraft({ ...draft, legs: draft.legs.map((x, j) => j === i ? { ...x, weight: +e.target.value } : x) })} className="w-20 rounded-full border border-[rgb(var(--t-bd))] bg-surface px-3 py-2" /><span className="text-parchment/50">weight</span>
                {!byName.has(l.coin.toLowerCase()) && <span className="text-bear text-xs">unknown market</span>}
                <button onClick={() => setDraft({ ...draft, legs: draft.legs.filter((_, j) => j !== i) })} className="text-parchment/40 hover:text-parchment ml-auto">✕</button>
              </div>
            ))}
            <div className="flex gap-2 pt-1">
              <button onClick={() => setDraft({ ...draft, legs: [...draft.legs, { coin: '', weight: 10 }] })} className="rounded-full border border-[rgb(var(--t-bd))] px-4 py-1.5">+ Leg</button>
              <button disabled={!dLegsOk} onClick={() => { save([...baskets.filter((b) => b.id !== draft.id), draft]); setDraft(null); }} className="rounded-full bg-parchment text-ink px-4 py-1.5 disabled:opacity-40">Save basket</button>
              <button onClick={() => setDraft(null)} className="text-parchment/50 px-3">Cancel</button>
            </div>
          </div>
        )}

        {baskets.length === 0 && !draft && <p className="text-parchment/50 text-sm">No baskets yet. Try 50/50 BTC/ETH with a 10% threshold.</p>}

        {baskets.map((b) => {
          const s = status(b); const over = s.total > 0 && s.maxDrift * 100 >= b.threshold; const ords = buildOrders(b);
          return (
            <div key={b.id} className="rounded-[18px] border border-[rgb(var(--t-bd))] p-5 mb-4">
              <div className="flex flex-wrap items-baseline gap-3">
                <h2 className="text-2xl">{b.name}</h2>
                <span className="text-parchment/60 text-sm">{b.side} · {usd(b.usd)} margin × {b.lev}x = {usd(b.usd * b.lev)} · rebalance at {b.threshold}% drift</span>
                <span className="ml-auto text-sm">{s.total ? <span className={over ? 'text-bear' : 'text-bull'}>{over ? 'Needs rebalance' : 'In balance'} (max drift {(s.maxDrift * 100).toFixed(0)}%)</span> : <span className="text-parchment/50">Not yet opened</span>}</span>
              </div>
              <div className="mt-3 space-y-2">
                {s.rows.map((r) => (
                  <div key={r.coin} className="text-sm">
                    <div className="flex justify-between"><span>{r.coin}</span><span className="text-parchment/70">{usd(r.value)} · {(r.actual * 100).toFixed(0)}% vs target {(r.target * 100).toFixed(0)}%</span></div>
                    <div className="h-1.5 rounded-full bg-parchment/10 relative"><div className="h-full rounded-full bg-brass" style={{ width: `${Math.min(100, r.actual * 100)}%` }} /><div className="absolute top-[-2px] h-[10px] w-[2px] bg-parchment" style={{ left: `${r.target * 100}%` }} /></div>
                  </div>
                ))}
              </div>
              {plan?.id === b.id ? (
                <div className="mt-4 text-sm">
                  <ul className="list-disc pl-5 text-parchment/80 mb-2">{plan.orders.map((o, i) => <li key={i}>{describe(o)}</li>)}</ul>
                  <button disabled={busy} onClick={() => run(b.id, plan.orders)} className="rounded-full bg-parchment text-ink px-4 py-1.5 mr-2">{busy ? 'Placing…' : 'Confirm orders'}</button>
                  <button onClick={() => setPlan(null)} className="text-parchment/50">Cancel</button>
                </div>
              ) : (
                <div className="mt-4 flex flex-wrap items-center gap-2 text-sm">
                  <button disabled={!trading || ords.length === 0} onClick={() => setPlan({ id: b.id, orders: ords })} className="rounded-full bg-parchment text-ink px-4 py-1.5 disabled:opacity-40">{s.total ? 'Rebalance' : 'Open basket'}</button>
                  <label className="flex items-center gap-1 text-parchment/70"><input type="checkbox" checked={!!b.auto} onChange={(e) => save(baskets.map((x) => x.id === b.id ? { ...x, auto: e.target.checked } : x))} />Auto-rebalance while this tab is open</label>
                  <button onClick={() => setDraft(b)} className="text-parchment/50 ml-auto">Edit</button>
                  <button onClick={() => save(baskets.filter((x) => x.id !== b.id))} className="text-parchment/40">Delete</button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
