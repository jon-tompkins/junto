'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { TopNav } from '@/components/top-nav';
import { MarketPicker } from '@/components/market-picker';
import { loadMarkets, connectWallet, type Market } from '@/lib/trading/hl-browser';
import { getToken, hasToken, listBaskets, saveBasket, deleteBasket } from '@/lib/baskets-client';
import { validateBasket, type Basket } from '@/lib/baskets';

// BYOB — build your own basket. Symbol, description, weighted long/short legs (must total 100%),
// a rebalance drift and public/private. Saved on the server; open it from the order screen
// on The Book like any market.

const blank = (): Basket => ({ symbol: '', description: '', legs: [{ market: 'BTC', side: 'long', weight: 50 }, { market: 'ETH', side: 'long', weight: 50 }], drift_pct: 20, is_public: false });
const input = 'rounded-full border border-[rgb(var(--t-bd))] bg-surface px-4 py-2 text-sm';

export default function BasketPage() {
  const [wallet, setWallet] = useState('');
  const [signed, setSigned] = useState(false);
  const [markets, setMarkets] = useState<Market[]>([]);
  const [mine, setMine] = useState<Basket[]>([]);
  const [pub, setPub] = useState<Basket[]>([]);
  const [draft, setDraft] = useState<Basket | null>(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const reload = async (w = wallet) => { try { const r = await listBaskets(w || undefined); setMine(r.mine); setPub(r.public); } catch (e: any) { setMsg(e.message); } };
  useEffect(() => { loadMarkets().then(setMarkets).catch(() => {}); reload(''); }, []);   // eslint-disable-line react-hooks/exhaustive-deps

  async function signIn() {
    try {
      setBusy(true); setMsg('');
      const w = wallet || (await connectWallet()); setWallet(w);
      await getToken(w); setSigned(true); await reload(w);
    } catch (e: any) { setMsg(e.message); } finally { setBusy(false); }
  }
  useEffect(() => { if (wallet) setSigned(hasToken(wallet)); }, [wallet]);

  const total = draft ? draft.legs.reduce((s, l) => s + (Number(l.weight) || 0), 0) : 0;
  const err = draft ? validateBasket(draft) : null;
  const markOk = draft ? draft.legs.every((l) => markets.some((m) => m.name.toLowerCase() === l.market.toLowerCase())) : false;

  async function save() {
    if (!draft || !wallet) return;
    setBusy(true); setMsg('');
    try {
      const norm = { ...draft, legs: draft.legs.map((l) => ({ ...l, market: markets.find((m) => m.name.toLowerCase() === l.market.toLowerCase())?.name ?? l.market, weight: +l.weight })) };
      await saveBasket(wallet, norm); setDraft(null); await reload();
    } catch (e: any) { setMsg(e.message); } finally { setBusy(false); }
  }

  const card = (b: Basket, own: boolean) => (
    <div key={b.id} className="rounded-[18px] border border-[rgb(var(--t-bd))] p-5 mb-3">
      <div className="flex flex-wrap items-baseline gap-3">
        <h2 className="text-2xl">★ {b.symbol}</h2>
        <span className="text-xs uppercase tracking-wider text-parchment/50">{b.is_public ? 'public' : 'private'} · rebalance at {b.drift_pct}% drift</span>
        {own && <span className="ml-auto flex gap-3 text-sm"><button onClick={() => setDraft(b)} className="text-parchment/60 hover:text-parchment">Edit</button><button onClick={async () => { if (confirm(`Delete ${b.symbol}?`)) { try { await deleteBasket(wallet, b.id!); await reload(); } catch (e: any) { setMsg(e.message); } } }} className="text-parchment/40 hover:text-bear">Delete</button></span>}
      </div>
      {b.description && <p className="text-sm text-parchment/60 mt-1">{b.description}</p>}
      <div className="mt-3 flex flex-wrap gap-2 text-sm">
        {b.legs.map((l) => <span key={l.market} className={`rounded-full border px-3 py-1 ${l.side === 'long' ? 'border-bull/40 text-bull' : 'border-bear/40 text-bear'}`}>{l.side === 'long' ? 'Long' : 'Short'} {l.market} {l.weight}%</span>)}
      </div>
    </div>
  );

  return (
    <div className="skin-folio min-h-screen bg-ink text-parchment">
      <TopNav />
      <div className="container mx-auto px-4 py-8 max-w-4xl">
        <Link href="/trade/book" className="text-parchment/60 hover:text-parchment/80 text-sm">← The Book</Link>
        <h1 className="text-4xl mt-2 mb-1">Baskets</h1>
        <p className="text-parchment/60 text-sm mb-5">Build a weighted basket of longs and shorts. Once saved, find it in the order screen on The Book, search by its symbol, and place it like any market.</p>

        <div className="flex flex-wrap items-center gap-2 mb-5 text-sm">
          {!signed ? <button disabled={busy} onClick={signIn} className="rounded-full border border-[rgb(var(--t-bd))] px-4 py-1.5 hover:border-brass transition">{busy ? 'Waiting…' : 'Sign in with wallet (free signature)'}</button>
            : <span className="text-bull">● Signed in as {wallet.slice(0, 6)}…{wallet.slice(-4)}</span>}
          <button disabled={!signed} onClick={() => setDraft(blank())} className="rounded-full bg-parchment text-ink px-4 py-1.5 ml-auto disabled:opacity-40">+ New basket</button>
        </div>
        {msg && <p className="text-xs text-bear mb-4 break-words">{msg}</p>}

        {draft && (
          <div className="rounded-[18px] border border-[rgb(var(--t-bd))] p-5 mb-6 text-sm space-y-3">
            <div className="flex flex-wrap gap-2">
              <input value={draft.symbol} onChange={(e) => setDraft({ ...draft, symbol: e.target.value.toUpperCase() })} placeholder="SYMBOL" maxLength={16} className={`${input} w-40 font-mono`} />
              <input value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} placeholder="Description" maxLength={280} className={`${input} flex-1 min-w-[200px]`} />
            </div>
            <div className="space-y-2">
              {draft.legs.map((l, i) => (
                <div key={i} className="flex flex-wrap gap-2 items-center">
                  <div className="w-52"><MarketPicker markets={markets} value={l.market} onChange={(v) => setDraft({ ...draft, legs: draft.legs.map((x, j) => j === i ? { ...x, market: v } : x) })} placeholder="Search markets" className={`${input} w-full`} /></div>
                  <div className="flex rounded-full border border-[rgb(var(--t-bd))] overflow-hidden">
                    {(['long', 'short'] as const).map((sd) => <button key={sd} type="button" onClick={() => setDraft({ ...draft, legs: draft.legs.map((x, j) => j === i ? { ...x, side: sd } : x) })} className={`px-3 py-1.5 ${l.side === sd ? (sd === 'long' ? 'bg-bull/20 text-bull' : 'bg-bear/20 text-bear') : 'text-parchment/50'}`}>{sd === 'long' ? 'Long' : 'Short'}</button>)}
                  </div>
                  <input type="number" min={0} step="any" value={l.weight} onChange={(e) => setDraft({ ...draft, legs: draft.legs.map((x, j) => j === i ? { ...x, weight: e.target.value === '' ? 0 : +e.target.value } : x) })} className={`${input} w-24`} /><span className="text-parchment/50">%</span>
                  {!markets.some((m) => m.name.toLowerCase() === l.market.toLowerCase()) && l.market && <span className="text-bear text-xs">unknown market</span>}
                  <button onClick={() => setDraft({ ...draft, legs: draft.legs.filter((_, j) => j !== i) })} className="text-parchment/40 hover:text-parchment ml-auto">✕</button>
                </div>
              ))}
              <div className="flex items-center gap-3">
                <button onClick={() => setDraft({ ...draft, legs: [...draft.legs, { market: '', side: 'long', weight: 0 }] })} className="rounded-full border border-[rgb(var(--t-bd))] px-4 py-1.5">+ Leg</button>
                <span className={Math.abs(total - 100) < 0.01 ? 'text-bull' : 'text-bear'}>Total {+total.toFixed(2)}% {Math.abs(total - 100) < 0.01 ? '✓' : '(must be 100%)'}</span>
              </div>
            </div>
            <div className="flex flex-wrap gap-4 items-center">
              <label className="flex items-center gap-2">Rebalance at drift <input type="number" min={1} max={100} value={draft.drift_pct} onChange={(e) => setDraft({ ...draft, drift_pct: +e.target.value })} className={`${input} w-20`} />%</label>
              <label className="flex rounded-full border border-[rgb(var(--t-bd))] overflow-hidden">
                {[false, true].map((p) => <button key={String(p)} type="button" onClick={() => setDraft({ ...draft, is_public: p })} className={`px-4 py-1.5 ${draft.is_public === p ? 'bg-parchment text-ink' : 'text-parchment/50'}`}>{p ? 'Public' : 'Private'}</button>)}
              </label>
            </div>
            {err && <p className="text-bear text-xs">{err}</p>}
            {!err && !markOk && <p className="text-bear text-xs">One or more markets are not recognised.</p>}
            <div className="flex gap-2">
              <button disabled={!!err || !markOk || busy} onClick={save} className="rounded-full bg-parchment text-ink px-5 py-1.5 disabled:opacity-40">{busy ? 'Saving…' : 'Save basket'}</button>
              <button onClick={() => setDraft(null)} className="text-parchment/50 px-3">Cancel</button>
            </div>
          </div>
        )}

        <h2 className="text-xl mt-2 mb-3">My baskets</h2>
        {!signed ? <p className="text-parchment/50 text-sm mb-6">Sign in to see and create your baskets.</p> : mine.length === 0 ? <p className="text-parchment/50 text-sm mb-6">None yet. Try 50/50 BTC/ETH.</p> : mine.map((b) => card(b, true))}
        <h2 className="text-xl mt-6 mb-3">Public baskets</h2>
        {pub.length === 0 ? <p className="text-parchment/50 text-sm">No public baskets yet.</p> : pub.map((b) => card(b, false))}
        <p className="text-xs text-parchment/40 mt-8">Rebalancing is not automatic yet. The drift setting is saved with the basket for when it is.</p>
      </div>
    </div>
  );
}
