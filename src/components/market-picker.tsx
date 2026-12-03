'use client';

import { useMemo, useState } from 'react';
import type { Market } from '@/lib/trading/hl-browser';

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

export function MarketPicker({ markets, value, onChange, placeholder = 'Search markets…', className = '' }: { markets: Market[]; value: string; onChange: (name: string) => void; placeholder?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const results = useMemo(() => searchMarkets(markets, value), [markets, value]);
  const pick = (m: Market) => { onChange(m.name); setOpen(false); };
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
          else if (e.key === 'Enter' && open && results[hi]) { e.preventDefault(); pick(results[hi]); }
        }}
        placeholder={placeholder}
        autoComplete="off"
        className={className}
      />
      {open && results.length > 0 && (
        <ul className="absolute z-50 left-0 right-0 mt-1 max-h-64 overflow-auto rounded-2xl border border-[rgb(var(--t-bd))] bg-surface shadow-lg py-1 text-sm">
          {results.map((m, i) => (
            <li key={m.name} onMouseDown={(e) => { e.preventDefault(); pick(m); }} onMouseEnter={() => setHi(i)} className={`flex items-center justify-between gap-2 px-4 py-2 cursor-pointer ${i === hi ? 'bg-parchment/10' : ''}`}>
              <span>{m.name}{m.dex && <span className="ml-2 text-[10px] uppercase border border-[rgb(var(--t-bd))] rounded px-1 text-parchment/50">hip-3</span>}</span>
              <span className="text-xs text-parchment/50">{vol(m.volume)} · up to {m.maxLeverage}x</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
