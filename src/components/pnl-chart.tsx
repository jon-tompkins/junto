'use client';

import { useEffect, useMemo, useRef, useState } from 'react';

type Series = Array<[number, number]>;
type BalPoint = [number, number, number]; // [ms, balance, net deposited]
type Transfer = { t: number; kind: 'deposit' | 'withdrawal'; usd: number; token: string };
type BalanceData = {
  ranges: Record<string, BalPoint[]>;
  balance: number; pnl: number; deposited: number; withdrawn: number; netDeposited: number;
  transfers: Transfer[];
};
const money = (n: number) => `$${Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const RANGES = ['1D', '7D', '30D', 'All'] as const;
type Range = (typeof RANGES)[number];

const usd = (n: number) => `${n < 0 ? '−' : n > 0 ? '+' : ''}$${Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtTime = (ms: number, range: Range) =>
  new Date(ms).toLocaleString([], range === '1D'
    ? { hour: 'numeric', minute: '2-digit' }
    : { month: 'short', day: 'numeric', ...(range === '7D' ? { hour: 'numeric' } : {}) });

// Cumulative P/L line for a mandate. Single series: the title names it, so no
// legend. Hover/touch shows a crosshair with time + value.
export function PnlChart({ mandateId, sourceNote }: { mandateId: string; sourceNote?: string }) {
  const [data, setData] = useState<{ source: string; ranges: Record<Range, Series>; balance?: BalanceData | null } | null>(null);
  const [view, setView] = useState<'pnl' | 'balance'>('pnl');
  const [err, setErr] = useState(false);
  const [range, setRange] = useState<Range>('7D');
  const [hover, setHover] = useState<number | null>(null);
  const [width, setWidth] = useState(800);
  const wrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    const load = () => fetch(`/api/admin/trading/mandates/${mandateId}/pnl-history`)
      .then(r => (r.ok ? r.json() : Promise.reject()))
      .then(d => { if (!cancelled) { setData(d); setErr(false); } })
      .catch(() => { if (!cancelled) setErr(true); });
    load();
    const id = setInterval(load, 120000);
    return () => { cancelled = true; clearInterval(id); };
  }, [mandateId]);

  useEffect(() => {
    if (!wrap.current) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(280, e.contentRect.width)));
    ro.observe(wrap.current);
    return () => ro.disconnect();
  }, []);

  const bal = data?.balance || null;
  const showBal = view === 'balance' && !!bal;
  const balPts: BalPoint[] = showBal ? (bal!.ranges?.[range] || []) : [];
  // Balance view plots the account value; the dashed line is net deposited, so
  // the gap between them is P/L.
  const series: Series = showBal ? balPts.map(([t, b]) => [t, b] as [number, number]) : (data?.ranges?.[range] || []);
  const H = 200, padL = 52, padR = 12, padT = 12, padB = 24;
  const geo = useMemo(() => {
    if (series.length < 2) return null;
    const t0 = series[0][0], t1 = series[series.length - 1][0];
    const vals = showBal ? balPts.flatMap(p => [p[1], p[2]]) : [0, ...series.map(p => p[1])];
    let lo = Math.min(...vals), hi = Math.max(...vals);
    if (hi - lo < 1) { hi += 0.5; lo -= 0.5; }
    const pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
    const x = (t: number) => padL + ((t - t0) / Math.max(1, t1 - t0)) * (width - padL - padR);
    const y = (v: number) => padT + (1 - (v - lo) / (hi - lo)) * (H - padT - padB);
    const line = series.map(([t, v], i) => `${i ? 'L' : 'M'}${x(t).toFixed(1)},${y(v).toFixed(1)}`).join('');
    const floor = showBal ? lo : 0;
    const area = `${line}L${x(t1).toFixed(1)},${y(floor).toFixed(1)}L${x(t0).toFixed(1)},${y(floor).toFixed(1)}Z`;
    // Net deposited as a step line (it only moves on transfers).
    const net = showBal ? balPts.map(([t, , n], i) => `${i ? `H${x(t).toFixed(1)}V` : `M${x(t).toFixed(1)},`}${y(n).toFixed(1)}`).join('') : '';
    return { t0, t1, lo, hi, x, y, line, area, net };
  }, [series, balPts, showBal, width]);

  const last = series.length ? series[series.length - 1][1] : 0;
  const lastNet = balPts.length ? balPts[balPts.length - 1][2] : 0;
  const up = showBal ? last >= lastNet : last >= 0;
  const color = up ? 'rgb(var(--t-bull))' : 'rgb(var(--t-bear))';
  const hp = hover != null ? series[hover] : null;
  const hb = showBal && hover != null ? balPts[hover] : null;
  const inRange = (bal?.transfers || []).filter(tr => geo && tr.t >= geo.t0 && tr.t <= geo.t1);

  const onMove = (clientX: number, rect: DOMRect) => {
    if (!geo) return;
    const px = clientX - rect.left;
    let best = 0, bd = Infinity;
    series.forEach(([t], i) => { const d = Math.abs(geo.x(t) - px); if (d < bd) { bd = d; best = i; } });
    setHover(best);
  };

  return (
    <div className="bg-surface border border-brass/28 rounded p-4 sm:p-5 mb-6">
      <div className="flex flex-wrap items-end justify-between gap-3 mb-3">
        <div>
          <div className="text-[10px] uppercase tracking-wider text-parchment/60 font-[var(--font-oswald)]">{showBal ? 'Account balance' : 'P/L'} · {range === 'All' ? 'all time' : range}</div>
          {showBal ? (
            <div className="text-2xl font-mono mt-0.5 text-parchment">{series.length ? money(hp ? hp[1] : last) : '—'}</div>
          ) : (
            <div className="text-2xl font-mono mt-0.5" style={{ color: hp ? (hp[1] >= 0 ? 'rgb(var(--t-bull))' : 'rgb(var(--t-bear))') : color }}>
              {series.length ? usd(hp ? hp[1] : last) : '—'}
            </div>
          )}
          <div className="text-[10px] text-parchment/50 font-mono min-h-3 leading-tight">
            {showBal
              ? (hb ? `${fmtTime(hb[0], range)} · start + deposits ${money(hb[2])} · gain ${usd(hb[1] - hb[2])}` : `dashed = ${range === 'All' ? 'net deposited' : 'start + deposits'} ${money(lastNet)} · gain ${usd(last - lastNet)}`)
              : hp ? fmtTime(hp[0], range) : (sourceNote || (data?.source === 'hl' ? 'perps P/L incl. unrealized, fees + funding · deposits excluded' : 'cumulative realized P/L'))}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
        {bal && (
          <div className="flex rounded border border-brass/28 overflow-hidden text-[11px] font-mono">
            {(['pnl', 'balance'] as const).map(v => (
              <button key={v} type="button" onClick={() => { setView(v); setHover(null); }}
                className={`px-2.5 py-1 transition ${v === view ? 'bg-brass text-ink' : 'text-parchment/60 hover:text-parchment'}`}>{v === 'pnl' ? 'P/L' : 'Balance'}</button>
            ))}
          </div>
        )}
        <div className="flex rounded border border-brass/28 overflow-hidden text-[11px] font-mono">
          {RANGES.map(r => (
            <button key={r} type="button" onClick={() => { setRange(r); setHover(null); }}
              className={`px-2.5 py-1 transition ${r === range ? 'bg-brass text-ink' : 'text-parchment/60 hover:text-parchment'}`}>{r}</button>
          ))}
        </div>
        </div>
      </div>
      <div ref={wrap} className="w-full">
        {err && !data ? (
          <p className="text-xs text-parchment/50 h-[200px] flex items-center">Couldn’t load P/L history.</p>
        ) : !geo ? (
          <p className="text-xs text-parchment/50 h-[200px] flex items-center">{data ? 'Not enough history for this range yet.' : 'Loading…'}</p>
        ) : (
          <svg width={width} height={H} className="block touch-none select-none"
            onMouseMove={e => onMove(e.clientX, e.currentTarget.getBoundingClientRect())}
            onMouseLeave={() => setHover(null)}
            onTouchMove={e => onMove(e.touches[0].clientX, e.currentTarget.getBoundingClientRect())}
            onTouchEnd={() => setHover(null)}>
            <defs>
              <linearGradient id="pnlFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={color} stopOpacity={last >= 0 ? 0.22 : 0.04} />
                <stop offset="100%" stopColor={color} stopOpacity={last >= 0 ? 0.02 : 0.22} />
              </linearGradient>
            </defs>
            {[geo.hi - (geo.hi - geo.lo) * 0.08, geo.lo + (geo.hi - geo.lo) * 0.08].map((v, i) => (
              <g key={i}>
                <line x1={padL} x2={width - padR} y1={geo.y(v)} y2={geo.y(v)} stroke="rgb(var(--t-parchment))" strokeOpacity={0.06} />
                <text x={padL - 6} y={geo.y(v) + 3} textAnchor="end" fontSize={10} fill="rgb(var(--t-parchment))" fillOpacity={0.45} fontFamily="monospace">{showBal ? money(v) : usd(v)}</text>
              </g>
            ))}
            {!showBal && (<>
              <line x1={padL} x2={width - padR} y1={geo.y(0)} y2={geo.y(0)} stroke="rgb(var(--t-parchment))" strokeOpacity={0.3} strokeDasharray="3 3" />
              <text x={padL - 6} y={geo.y(0) + 3} textAnchor="end" fontSize={10} fill="rgb(var(--t-parchment))" fillOpacity={0.6} fontFamily="monospace">$0</text>
            </>)}
            {showBal && <path d={geo.net} fill="none" stroke="rgb(var(--t-parchment))" strokeOpacity={0.55} strokeWidth={1.5} strokeDasharray="4 3" />}
            {showBal && inRange.map((tr, i) => (
              <g key={i}>
                <title>{`${tr.kind === 'deposit' ? 'Deposit' : 'Withdrawal'} ${money(tr.usd)}${tr.token !== 'USDC' ? ` (${tr.token})` : ''} · ${new Date(tr.t).toLocaleDateString()}`}</title>
                <path d={tr.kind === 'deposit'
                  ? `M${geo.x(tr.t)},${H - padB - 7}l-4,7h8z`
                  : `M${geo.x(tr.t)},${H - padB}l-4,-7h8z`}
                  fill={tr.kind === 'deposit' ? 'rgb(var(--t-bull))' : 'rgb(var(--t-bear))'} fillOpacity={0.85} />
              </g>
            ))}
            <path d={geo.area} fill="url(#pnlFill)" />
            <path d={geo.line} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            <text x={padL} y={H - 6} fontSize={10} fill="rgb(var(--t-parchment))" fillOpacity={0.45} fontFamily="monospace">{fmtTime(geo.t0, range)}</text>
            <text x={width - padR} y={H - 6} textAnchor="end" fontSize={10} fill="rgb(var(--t-parchment))" fillOpacity={0.45} fontFamily="monospace">{fmtTime(geo.t1, range)}</text>
            {hp && (
              <g pointerEvents="none">
                <line x1={geo.x(hp[0])} x2={geo.x(hp[0])} y1={padT} y2={H - padB} stroke="rgb(var(--t-parchment))" strokeOpacity={0.35} />
                <circle cx={geo.x(hp[0])} cy={geo.y(hp[1])} r={4.5} fill={hp[1] >= 0 ? 'rgb(var(--t-bull))' : 'rgb(var(--t-bear))'} stroke="rgb(var(--t-surface, 20 20 20))" strokeWidth={2} />
              </g>
            )}
          </svg>
        )}
      </div>
      {showBal && bal && (
        <div className="mt-3 pt-3 border-t border-brass/15 grid grid-cols-2 sm:grid-cols-4 gap-3 text-[11px] font-mono">
          {[
            ['Deposited', money(bal.deposited), `${bal.transfers.filter(t => t.kind === 'deposit').length} transfers`],
            ['Withdrawn', money(bal.withdrawn), `${bal.transfers.filter(t => t.kind === 'withdrawal').length} transfers`],
            ['Net in', money(bal.netDeposited), 'deposited − withdrawn'],
            ['Account P/L', usd(bal.pnl), bal.netDeposited > 0 ? `${((bal.pnl / bal.netDeposited) * 100).toFixed(1)}% on net in` : 'all time'],
          ].map(([k, v, sub]) => (
            <div key={k}>
              <div className="text-[10px] uppercase tracking-wider text-parchment/50 font-[var(--font-oswald)]">{k}</div>
              <div className="text-parchment mt-0.5" style={k === 'Account P/L' ? { color: bal.pnl >= 0 ? 'rgb(var(--t-bull))' : 'rgb(var(--t-bear))' } : undefined}>{v}</div>
              <div className="text-parchment/40">{sub}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
