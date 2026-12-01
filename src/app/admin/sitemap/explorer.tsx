'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';

export interface SitemapNode {
  route: string; title: string; purpose: string; group: string; access: string;
  linksTo: string[]; fromPages: string[]; fromShared: string[]; redirectsTo: string | null;
}

const ACCESS_STYLE: Record<string, string> = {
  public: 'text-emerald-400 border-emerald-400/30',
  login: 'text-sky-400 border-sky-400/30',
  operator: 'text-amber-400 border-amber-400/30',
  admin: 'text-rose-400 border-rose-400/30',
  alias: 'text-parchment/40 border-parchment/20',
};

const hrefFor = (r: string) => (r.includes('[') ? null : r);

function RouteChip({ r, onPick }: { r: string; onPick: (r: string) => void }) {
  return (
    <button onClick={() => onPick(r)} className="px-1.5 py-0.5 rounded border border-[rgb(var(--t-brass)/0.28)] text-[11px] text-parchment/70 hover:text-brass hover:border-brass transition font-mono">
      {r}
    </button>
  );
}

export function SitemapExplorer(props: {
  nodes: SitemapNode[]; groups: { key: string; blurb: string }[]; nav: string[];
  orphans: string[]; fragile: string[]; staticPages: string[]; apiGroups: [string, number][]; cronCount: number;
}) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const byRoute = useMemo(() => new Map(props.nodes.map((n) => [n.route, n])), [props.nodes]);
  const ql = q.trim().toLowerCase();
  const match = (n: SitemapNode) => !ql || `${n.route} ${n.title} ${n.purpose}`.toLowerCase().includes(ql);
  const pick = (r: string) => {
    setOpen(r);
    setQ('');
    setTimeout(() => document.getElementById(`node-${r}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50);
  };
  const nav = props.nav.filter((r) => byRoute.has(r));

  return (
    <div className="space-y-10">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[
          ['Pages', props.nodes.length],
          ['Nothing links to', props.orphans.length],
          ['Linked from only 1 place', props.fragile.length],
          ['Cron jobs / API groups', `${props.cronCount} / ${props.apiGroups.length}`],
        ].map(([l, v]) => (
          <div key={String(l)} className="rounded border border-[rgb(var(--t-brass)/0.28)] bg-surface px-4 py-3">
            <div className="text-[11px] uppercase tracking-wider text-parchment/50">{l}</div>
            <div className="text-2xl font-semibold text-parchment">{v}</div>
          </div>
        ))}
      </div>

      <section>
        <h2 className="text-lg font-semibold font-[var(--font-oswald)] uppercase tracking-wide mb-2">Navigation gaps</h2>
        <p className="text-sm text-parchment/60 mb-3">Pages that exist but that nothing in the app links to are only reachable by typing the URL (or via sitemap.xml / search). These are the first candidates to wire into navigation.</p>
        <div className="mb-3"><div className="text-xs text-parchment/50 mb-1">Nothing links here</div><div className="flex flex-wrap gap-1.5">{props.orphans.map((r) => <RouteChip key={r} r={r} onPick={pick} />)}</div></div>
        <div><div className="text-xs text-parchment/50 mb-1">Linked from a single place (fragile)</div><div className="flex flex-wrap gap-1.5">{props.fragile.map((r) => <RouteChip key={r} r={r} onPick={pick} />)}</div></div>
      </section>

      <section>
        <h2 className="text-lg font-semibold font-[var(--font-oswald)] uppercase tracking-wide mb-2">What the top nav reaches today</h2>
        <div className="flex flex-wrap gap-1.5">{nav.map((r) => <RouteChip key={r} r={r} onPick={pick} />)}</div>
      </section>

      <section>
        <div className="flex items-center justify-between gap-3 flex-wrap mb-3">
          <h2 className="text-lg font-semibold font-[var(--font-oswald)] uppercase tracking-wide">All pages</h2>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter by route, name, purpose…" className="px-3 py-1.5 rounded bg-surface border border-[rgb(var(--t-brass)/0.28)] text-sm w-72 max-w-full" />
        </div>
        <div className="space-y-8">
          {props.groups.map((g) => {
            const list = props.nodes.filter((n) => n.group === g.key && match(n));
            if (!list.length) return null;
            return (
              <div key={g.key}>
                <div className="text-sm font-semibold text-brass">{g.key} <span className="text-parchment/40 font-normal">· {list.length}</span></div>
                <div className="text-xs text-parchment/50 mb-2">{g.blurb}</div>
                <div className="space-y-2">
                  {list.map((n) => {
                    const isOpen = open === n.route;
                    const inbound = n.fromPages.length + n.fromShared.length;
                    return (
                      <div key={n.route} id={`node-${n.route}`} className="rounded border border-[rgb(var(--t-brass)/0.2)] bg-surface">
                        <button onClick={() => setOpen(isOpen ? null : n.route)} className="w-full text-left px-4 py-2.5 flex items-center gap-3 flex-wrap">
                          <span className="font-mono text-sm text-parchment">{n.route}</span>
                          <span className="text-sm text-parchment/80">{n.title}</span>
                          <span className={`text-[10px] uppercase tracking-wider border rounded px-1.5 py-0.5 ${ACCESS_STYLE[n.access]}`}>{n.access}</span>
                          {inbound === 0 && n.access !== 'alias' && <span className="text-[10px] uppercase tracking-wider border rounded px-1.5 py-0.5 text-rose-400 border-rose-400/30">no inbound links</span>}
                          <span className="ml-auto text-xs text-parchment/40">← {inbound} · → {n.linksTo.length}</span>
                        </button>
                        {isOpen && (
                          <div className="px-4 pb-4 pt-1 space-y-3 text-sm">
                            <p className="text-parchment/70">{n.purpose}</p>
                            {n.redirectsTo && <p className="text-parchment/60">Redirects to <RouteChip r={n.redirectsTo} onPick={pick} /></p>}
                            {hrefFor(n.route) && <Link href={hrefFor(n.route)!} className="text-xs text-brass hover:underline">Open page →</Link>}
                            <div><div className="text-xs text-parchment/50 mb-1">Reached from</div>
                              <div className="flex flex-wrap gap-1.5">
                                {n.fromPages.map((r) => <RouteChip key={r} r={r} onPick={pick} />)}
                                {n.fromShared.map((f) => <span key={f} className="px-1.5 py-0.5 rounded border border-parchment/20 text-[11px] text-parchment/50 font-mono">shared: {f}</span>)}
                                {inbound === 0 && <span className="text-xs text-parchment/40">nothing</span>}
                              </div></div>
                            <div><div className="text-xs text-parchment/50 mb-1">Links to</div>
                              <div className="flex flex-wrap gap-1.5">{n.linksTo.map((r) => <RouteChip key={r} r={r} onPick={pick} />)}{!n.linksTo.length && <span className="text-xs text-parchment/40">nothing (dead end)</span>}</div></div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <section>
        <h2 className="text-lg font-semibold font-[var(--font-oswald)] uppercase tracking-wide mb-2">Outside the app router</h2>
        <div className="text-sm text-parchment/70 space-y-2">
          <div><span className="text-parchment/50">Static pages in /public: </span>{props.staticPages.map((f) => <a key={f} href={`/${f}`} className="font-mono text-xs text-brass hover:underline mr-3">/{f}</a>)}</div>
          <div><span className="text-parchment/50">API route groups: </span><span className="font-mono text-xs">{props.apiGroups.map(([k, n]) => `${k} (${n})`).join(' · ')}</span></div>
        </div>
      </section>
    </div>
  );
}
