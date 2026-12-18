'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { PodAvatar } from './avatar';
import { podColor, signed, TIER_LABEL, type PodNode, type PodsData } from '@/lib/pods';

const radius = (n: PodNode) =>
  n.kind === 'candidate' ? 9 : n.tier === 'right' ? 22 : n.tier === 'promising' ? 18 : 13;

export function PodsExplorer({ data }: { data: PodsData }) {
  const [pod, setPod] = useState<number | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [sel, setSel] = useState<string | null>(
    () => [...data.nodes].filter((n) => n.tier === 'right').sort((a, b) => Number(!!a.quiet) - Number(!!b.quiet) || (b.score ?? 0) - (a.score ?? 0))[0]?.id ?? null,
  );
  // The default pick fills the side panel but doesn't dim the map until someone clicks.
  const [picked, setPicked] = useState(false);
  const [broken, setBroken] = useState<Set<string>>(new Set());

  const byId = useMemo(() => new Map(data.nodes.map((n) => [n.id, n])), [data]);
  const nbrs = useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const l of data.links) {
      if (!m.has(l.s)) m.set(l.s, new Set());
      if (!m.has(l.t)) m.set(l.t, new Set());
      m.get(l.s)!.add(l.t);
      m.get(l.t)!.add(l.s);
    }
    return m;
  }, [data]);

  const focus = hover ?? (picked ? sel : null);
  const focusSet = focus ? new Set([focus, ...(nbrs.get(focus) ?? [])]) : null;
  const dim = (id: string) => (pod != null && byId.get(id)?.c !== pod) || (focusSet != null && !focusSet.has(id));
  const selected = sel ? byId.get(sel) : undefined;
  // Draw big nodes last so they sit on top.
  const order = [...data.nodes].sort((a, b) => radius(a) - radius(b));

  return (
    <div>
      <div className="flex flex-wrap gap-1.5 mb-3">
        <button
          onClick={() => { setPod(null); setPicked(false); }}
          className={`text-[11px] px-2 py-1 rounded border ${pod == null ? 'border-brass text-brass' : 'border-[rgb(var(--t-brass)/0.2)] text-parchment/60 hover:text-parchment'}`}
        >
          All pods
        </button>
        {Object.entries(data.clusters).map(([id, label]) => (
          <button
            key={id}
            onClick={() => setPod(pod === Number(id) ? null : Number(id))}
            className={`text-[11px] px-2 py-1 rounded border flex items-center gap-1.5 ${pod === Number(id) ? 'border-brass text-parchment' : 'border-[rgb(var(--t-brass)/0.2)] text-parchment/60 hover:text-parchment'}`}
          >
            <span className="w-2 h-2 rounded-full" style={{ background: podColor(Number(id)) }} />
            {label}
          </button>
        ))}
        {pod != null && data.juntos?.[String(pod)] && (
          <Link href={`/junto/${data.juntos[String(pod)]}`} className="text-[11px] px-2 py-1 text-brass hover:underline">
            Open {data.clusters[String(pod)]} junto →
          </Link>
        )}
      </div>

      <div className="grid lg:grid-cols-[minmax(0,1fr)_300px] gap-4">
        <div className="rounded-lg border border-[rgb(var(--t-brass)/0.18)] bg-surface overflow-hidden">
          <svg viewBox={`0 0 ${data.w} ${data.h}`} className="w-full h-auto block select-none" onMouseLeave={() => setHover(null)}>
            <defs>
              <clipPath id="pod-av" clipPathUnits="objectBoundingBox">
                <circle cx="0.5" cy="0.5" r="0.5" />
              </clipPath>
            </defs>
            <g>
              {data.links.map((l, i) => {
                const a = byId.get(l.s), b = byId.get(l.t);
                if (!a || !b) return null;
                const hot = focus != null && (l.s === focus || l.t === focus);
                const off = dim(l.s) || dim(l.t);
                return (
                  <line
                    key={i}
                    x1={a.x} y1={a.y} x2={b.x} y2={b.y}
                    stroke={hot ? '#e0b45c' : l.kind === 'direct' ? '#c8bfa8' : '#8a8475'}
                    strokeOpacity={hot ? 0.75 : off ? 0.03 : l.kind === 'direct' ? 0.16 : 0.1}
                    strokeDasharray={l.kind === 'shared' ? '3 4' : undefined}
                    strokeWidth={hot ? 1.6 : l.kind === 'direct' ? Math.min(2.5, 0.5 + Math.log1p(l.w) * 0.4) : 0.8}
                  />
                );
              })}
            </g>
            <g>
              {order.map((n) => {
                const r = radius(n);
                const col = podColor(n.c);
                const off = dim(n.id);
                const showImg = n.avatar && !broken.has(n.id);
                return (
                  <g
                    key={n.id}
                    transform={`translate(${n.x},${n.y})`}
                    opacity={off ? 0.15 : 1}
                    className="cursor-pointer"
                    onMouseEnter={() => setHover(n.id)}
                    onClick={() => { if (picked && sel === n.id) setPicked(false); else { setSel(n.id); setPicked(true); } }}
                  >
                    <title>{`@${n.id}${n.tier ? ` · ${TIER_LABEL[n.tier]}` : ' · not tracked yet'}`}</title>
                    {showImg ? (
                      <image
                        href={n.avatar!}
                        x={-r} y={-r} width={r * 2} height={r * 2}
                        clipPath="url(#pod-av)"
                        preserveAspectRatio="xMidYMid slice"
                        onError={() => setBroken((s) => new Set(s).add(n.id))}
                      />
                    ) : (
                      <>
                        <circle r={r} fill="#1d1b17" />
                        <text textAnchor="middle" dy="0.35em" fontSize={r * 0.95} fill={col} className="font-mono uppercase">
                          {n.id.slice(0, 1)}
                        </text>
                      </>
                    )}
                    <circle
                      r={r + 1}
                      fill="none"
                      stroke={col}
                      strokeWidth={n.tier === 'right' ? 3 : n.tier === 'promising' ? 2 : 1.4}
                      strokeDasharray={n.kind === 'candidate' ? '2 2' : undefined}
                    />
                    {sel === n.id && <circle r={r + 5} fill="none" stroke="#e0b45c" strokeWidth={1.5} />}
                    {n.quiet && <circle cx={r * 0.75} cy={-r * 0.75} r={3.5} fill="#9aa0a6" stroke="#1d1b17" strokeWidth={1} />}
                  </g>
                );
              })}
            </g>
            {/* Labels on their own layer so avatars never cover them. */}
            <g className="pointer-events-none font-mono">
              {order.map((n) => {
                const show = n.kind === 'tracked' && (n.tier !== 'other' || focus === n.id || focusSet?.has(n.id));
                if (!show || dim(n.id)) return null;
                return (
                  <text key={n.id} x={n.x} y={n.y + radius(n) + 12} textAnchor="middle" fontSize={11} fill="#e9e2cf" stroke="#14130f" strokeWidth={3} paintOrder="stroke">
                    {n.id}
                  </text>
                );
              })}
            </g>
          </svg>
          <div className="flex flex-wrap gap-x-4 gap-y-1 px-3 py-2 border-t border-[rgb(var(--t-brass)/0.12)] text-[10px] text-parchment/50">
            <span>Ring colour = pod · thick ring = right · medium = promising</span>
            <span>Dashed ring = not tracked yet (the pod talks to them)</span>
            <span>Solid line = they reply/quote/mention each other · dotted = talk to the same people</span>
            <span>Grey dot = silent (no tweets in {data.silentDays}+ days; dropped after {data.dropDays})</span>
          </div>
        </div>

        <ProfilePanel node={selected} data={data} onPick={(id) => { setSel(id); setPicked(true); }} />
      </div>
    </div>
  );
}

function ProfilePanel({ node, data, onPick }: { node?: PodNode; data: PodsData; onPick: (id: string) => void }) {
  if (!node) {
    return <aside className="rounded-lg border border-[rgb(var(--t-brass)/0.18)] bg-surface p-4 text-sm text-parchment/55">Click anyone on the map.</aside>;
  }
  const pod = data.clusters[String(node.c)];
  return (
    <aside className="rounded-lg border border-[rgb(var(--t-brass)/0.18)] bg-surface p-4 text-sm self-start lg:max-h-[760px] overflow-y-auto">
      <div className="flex items-center gap-3 mb-3">
        <PodAvatar handle={node.id} src={node.avatar} size={44} ring={podColor(node.c)} />
        <div className="min-w-0">
          <div className="font-mono truncate">@{node.id}</div>
          <div className="text-[11px] text-parchment/55">
            {pod} · {node.kind === 'candidate' ? 'not tracked yet' : TIER_LABEL[node.tier ?? 'other']}
          </div>
        </div>
      </div>

      {node.quiet && (
        <p className="text-[11px] text-parchment/60 border border-[rgb(var(--t-brass)/0.18)] rounded px-2 py-1.5 mb-3">
          Silent: no new tweets since {node.lastTweet}. Their open calls are still marked to market, but nothing new will come in. They drop off this page after {data.dropDays} days of silence.
        </p>
      )}

      {node.kind === 'candidate' ? (
        <div className="text-[12px] text-parchment/70 space-y-2">
          <p>{node.by?.length} tracked members of this pod talk to them ({node.inter} interactions). We don&apos;t score them yet.</p>
          <div className="flex flex-wrap gap-1">
            {node.by?.map((h) => (
              <button key={h} onClick={() => onPick(h)} className="font-mono text-[11px] text-brass/80 hover:text-brass">@{h}</button>
            ))}
          </div>
        </div>
      ) : (
        <>
          <dl className="grid grid-cols-3 gap-2 mb-3 text-center">
            <Stat k="Avg alpha" v={signed(node.alpha)} tone={node.alpha} />
            <Stat k="Hit rate" v={node.hit != null ? `${Math.round(node.hit * 100)}%` : '—'} />
            <Stat k="Profit factor" v={node.pf != null ? node.pf.toFixed(2) : '—'} />
            <Stat k="Calls" v={`${node.n}${node.nOpen ? ` · ${node.nOpen}o` : ''}`} />
            <Stat k="Ex-best PF" v={node.pfx != null ? node.pfx.toFixed(2) : '—'} />
            <Stat k="Green months" v={node.pm != null ? `${Math.round(node.pm * 100)}%` : '—'} />
          </dl>
          {node.calls && node.calls.length > 0 ? (
            <>
              <h3 className="text-[10px] uppercase tracking-wide text-brass/70 mb-1">Scored calls (1–6 months)</h3>
              <ul className="divide-y divide-[rgb(var(--t-brass)/0.1)] text-[12px] font-mono">
                {node.calls.map((c, i) => (
                  <li key={i} className="flex items-center justify-between py-1 gap-2">
                    <span className="flex items-center gap-2 min-w-0">
                      <Link href={`/positions/${encodeURIComponent(c.t)}`} className="hover:text-brass">{c.t}</Link>
                      <span className={c.s === 'bearish' ? 'text-bear/80' : 'text-bull/80'}>{c.s === 'bearish' ? 'short' : 'long'}</span>
                      {c.o === 1 && <span className="text-[10px] text-parchment/40">open</span>}
                    </span>
                    <span className="flex items-center gap-2 shrink-0">
                      <span className="text-[10px] text-parchment/40">{c.e.slice(2)}</span>
                      <span className={c.a >= 0 ? 'text-bull' : 'text-bear'}>{signed(c.a)}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="text-[12px] text-parchment/55">Top names: {node.top?.join(', ')}</p>
          )}
          <div className="flex flex-wrap gap-x-4 mt-3 text-[12px]">
            <Link href={`/sources/${node.id}`} className="text-brass hover:underline">Full source profile →</Link>
            {data.juntos?.[String(node.c)] && (
              <Link href={`/junto/${data.juntos[String(node.c)]}`} className="text-brass hover:underline">{pod} junto →</Link>
            )}
          </div>
        </>
      )}
    </aside>
  );
}

function Stat({ k, v, tone }: { k: string; v: string; tone?: number }) {
  return (
    <div className="rounded bg-raised/60 px-1.5 py-1.5">
      <dd className={`font-mono text-[13px] ${tone == null ? '' : tone >= 0 ? 'text-bull' : 'text-bear'}`}>{v}</dd>
      <dt className="text-[9px] uppercase tracking-wide text-parchment/45">{k}</dt>
    </div>
  );
}
