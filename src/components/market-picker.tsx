'use client';

import { useMemo, useState } from 'react';
import type { Market } from '@/lib/trading/hl-browser';
import type { Basket } from '@/lib/baskets';

// Searchable market combobox. Empty query = top markets by 24h volume; typing "bb" finds
// "xyz:BB" (matches the ticker part after the dex prefix as well as the full name).

const vol = (n: number) => (n >= 1e9 ? `$${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${Math.round(n / 1e3)}K` : `$${Math.round(n)}`);

export function searchMarkets(markets: Market[], q: string, limit = 8): Market[] {
  const s = q.trim().toLowerCase();
  if (!s) return [...markets].sort((a, b) => b.volume - a.volume).slice(0, limit);
  const scored: [number, Market][] = [];
  for (const m of markets) {
    const n = m.name.toLowerCase(), t = n.includes(':') ? n.split(':')[1] : n;
    const r = n === s || t === s ? 0 : t.startsWith(s) || n.startsWith(s) ? 1 : t.includes(s) || n.includes(s) ? 2 : -1;
    if (r >= 0) scored.push([r, m]);
  }
  return scored.sort((a, b) => a[0] - b[0] || b[1].volume - a[1].volume).slice(0, limit).map((x) => x[1]);
}

export function MarketPicker({ markets, value, onChange, baskets = [], onPickBasket, placeholder = 'Search markets…', className = '' }: { markets: Market[]; value: string; onChange: (name: string) => void; baskets?: Basket[]; onPickBasket?: (b: Basket) => void; placeholder?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const q = value.trim().replace(/^★\s*/, '').toLowerCase();
  const bk = useMemo(() => (onPickBasket ? baskets.filter((b) => !q || b.symbol.toLowerCase().includes(q) || (b.description ?? '').toLowerCase().includes(q)).slice(0, 4) : []), [baskets, q, onPickBasket]);
  const mk = useMemo(() => searchMarkets(markets, value.replace(/^★\s*/, '')), [markets, value]);
  const results: ({ kind: 'm'; m: Market } | { kind: 'b'; b: Basket })[] = [...bk.map((b) => ({ kind: 'b' as const, b })), ...mk.map((m) => ({ kind: 'm' as const, m }))];
  const pickR = (r: (typeof results)[number]) => { if (r.kind === 'b') onPickBasket?.(r.b); else onChange(r.m.name); setOpen(false); };
  return (
    <div className="relative">
      <input
        value={value}
        onChange={(e) => { onChange(e.target.value); setOpen(true); setHi(0); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(h + 1, results.length - 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)); }
          else if (e.key === 'Enter' && open && results[hi]) { e.preventDefault(); pickR(results[hi]); }
        }}
        placeholder={placeholder}
        autoComplete="off"
        className={className}
      />
      {open && results.length > 0 && (
        <ul className="absolute z-50 left-0 right-0 mt-1 max-h-64 overflow-auto rounded-2xl border border-[rgb(var(--t-bd))] bg-surface shadow-lg py-1 text-sm">
          {results.map((r, i) => (
            <li key={r.kind === 'b' ? `b:${r.b.id ?? r.b.symbol}` : r.m.name} onMouseDown={(e) => { e.preventDefault(); pickR(r); }} onMouseEnter={() => setHi(i)} className={`flex items-center justify-between gap-2 px-4 py-2 cursor-pointer ${i === hi ? 'bg-parchment/10' : ''}`}>
              {r.kind === 'b' ? (
                <>
                  <span>★ {r.b.symbol}<span className="ml-2 text-[10px] uppercase border border-brass/50 text-brass rounded px-1">basket</span></span>
                  <span className="text-xs text-parchment/50 truncate max-w-[55%]">{r.b.legs.map((l) => `${l.side === 'short' ? '−' : ''}${l.market} ${l.weight}%`).join(' ')}</span>
                </>
              ) : (
                <>
                  <span>{r.m.name}{r.m.dex && <span className="ml-2 text-[10px] uppercase border border-[rgb(var(--t-bd))] rounded px-1 text-parchment/50">hip-3</span>}</span>
                  <span className="text-xs text-parchment/50">{vol(r.m.volume)} · up to {r.m.maxLeverage}x</span>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
