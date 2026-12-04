import { Metadata } from 'next';
import Link from 'next/link';
import { TopNav } from '@/components/top-nav';
import { PhaseChip, PHASE_TEXT } from '@/components/technicals/phase-chip';
import { getBoard, type TechRow } from '@/lib/technicals/read';
import { PHASES, PHASE_LABEL, PHASE_BLURB, type Phase } from '@/lib/technicals/phase';
import { MARKET, SECTORS, INDUSTRIES, BENCHMARK_BY_TICKER } from '@/lib/technicals/universe';

export const revalidate = 1800;

export const metadata: Metadata = {
  title: 'Sectors & trend phases — market, sector and name technicals',
  description:
    'Daily trend phase for the market, every sector, key industries and every name our tracked analysts cover: breaking out, running, topping, crabbing, rolling over, dropping or bottoming.',
  alternates: { canonical: 'https://www.myjunto.xyz/sectors' },
};

const fmt = (x: number | null | undefined) => (x == null ? '—' : `${x >= 0 ? '+' : ''}${x.toFixed(1)}%`);
const NAME_CAP = 24;
const NAME_CAP_MOBILE = 8;
const TURN_CAP = 30;
const TURN_PHASES: Phase[] = ['breaking_out', 'bottoming', 'rolling_over'];

function BenchRow({ row, label, ticker, mix }: { row?: TechRow; label: string; ticker: string; mix?: Partial<Record<Phase, number>> }) {
  const total = mix ? Object.values(mix).reduce((s, n) => s + (n ?? 0), 0) : 0;
  return (
    <li className="py-2">
      <div className="flex items-center justify-between gap-3">
        <span className="min-w-0 truncate">
          <Link href={mix ? `/sectors?s=${ticker}#names` : `/tickers/${ticker}`} className="text-sm text-parchment/90 hover:text-brass">
            {label}
          </Link>{' '}
          <span className="text-xs font-mono text-parchment/45">{ticker}</span>
        </span>
        <span className="flex items-center gap-3 shrink-0">
          <span className="hidden sm:inline text-[11px] font-mono text-parchment/50">
            {row ? `50d ${fmt(row.metrics.d50)} · 1m ${fmt(row.metrics.r20)}` : ''}
          </span>
          {row ? <PhaseChip phase={row.phase} small /> : <span className="text-[11px] text-parchment/40">no data</span>}
        </span>
      </div>
      {mix && total > 0 && (
        <div className="mt-1.5 flex h-1.5 rounded overflow-hidden" title={`${total} tracked names`}>
          {PHASES.filter((p) => mix[p]).map((p) => (
            <div key={p} className={`${PHASE_TEXT[p]} bg-current opacity-70`} style={{ width: `${((mix[p] ?? 0) / total) * 100}%` }} title={`${mix[p]} ${PHASE_LABEL[p]}`} />
          ))}
        </div>
      )}
    </li>
  );
}

export default async function SectorsPage({ searchParams }: { searchParams: Promise<{ s?: string }> }) {
  const { s } = await searchParams;
  const filter = s && BENCHMARK_BY_TICKER.has(s.toUpperCase()) ? s.toUpperCase() : null;
  const { bench, names, changes } = await getBoard().catch(() => ({ bench: new Map<string, TechRow>(), names: [] as TechRow[], changes: [] }));

  // Phase mix of tracked names inside each sector / industry ETF.
  const mixBy = (key: 'sector_etf' | 'industry_etf') => {
    const m = new Map<string, Partial<Record<Phase, number>>>();
    for (const n of names) {
      const k = n[key];
      if (!k) continue;
      const cur = m.get(k) ?? {};
      cur[n.phase] = (cur[n.phase] ?? 0) + 1;
      m.set(k, cur);
    }
    return m;
  };
  const sectorMix = mixBy('sector_etf');
  const industryMix = mixBy('industry_etf');

  const shown = filter ? names.filter((n) => n.sector_etf === filter || n.industry_etf === filter) : names;
  const byPhase = new Map<Phase, TechRow[]>(PHASES.map((p) => [p, []]));
  for (const n of shown) byPhase.get(n.phase)!.push(n);
  for (const list of byPhase.values()) list.sort((a, b) => (b.metrics.r20 ?? 0) - (a.metrics.r20 ?? 0));

  const asOf = bench.get('SPY')?.as_of ?? names[0]?.as_of ?? null;
  const breakouts = changes.filter((c) => c.to_phase === 'breaking_out' || c.to_phase === 'rolling_over' || c.to_phase === 'bottoming');

  return (
    <div className="skin-folio min-h-screen bg-ink text-parchment">
      <TopNav />
      <main className="max-w-5xl mx-auto px-5 py-8">
        <h1 className="text-2xl md:text-3xl font-semibold mb-1">Sectors &amp; trend phases</h1>
        <p className="text-sm text-parchment/55 mb-6">
          Where every chart sits in its cycle, from price alone, refreshed after each close.
          {asOf && <span className="font-mono"> As of {asOf}.</span>} {names.length} names tracked.
        </p>

        <div className="mb-8 flex flex-wrap gap-x-4 gap-y-1.5 text-[11px] text-parchment/55">
          {PHASES.map((p) => (
            <span key={p} className="flex items-center gap-1.5">
              <PhaseChip phase={p} small />
              <span className="hidden md:inline">{PHASE_BLURB[p]}</span>
            </span>
          ))}
        </div>

        <div className="grid md:grid-cols-2 gap-6 mb-8">
          <section className="rounded-lg border border-[rgb(var(--t-brass)/0.18)] bg-surface p-4">
            <h2 className="text-[11px] uppercase tracking-wide text-brass/70 font-[var(--font-oswald)] mb-1">Market</h2>
            <ul className="divide-y divide-[rgb(var(--t-brass)/0.12)]">
              {MARKET.map((b) => (
                <BenchRow key={b.ticker} ticker={b.ticker} label={b.label} row={bench.get(b.ticker)} />
              ))}
            </ul>
            <h2 className="text-[11px] uppercase tracking-wide text-brass/70 font-[var(--font-oswald)] mt-5 mb-1">Sectors</h2>
            <ul className="divide-y divide-[rgb(var(--t-brass)/0.12)]">
              {SECTORS.map((b) => (
                <BenchRow key={b.ticker} ticker={b.ticker} label={b.label} row={bench.get(b.ticker)} mix={sectorMix.get(b.ticker) ?? {}} />
              ))}
            </ul>
          </section>
          <section className="rounded-lg border border-[rgb(var(--t-brass)/0.18)] bg-surface p-4">
            <h2 className="text-[11px] uppercase tracking-wide text-brass/70 font-[var(--font-oswald)] mb-1">Industries &amp; themes</h2>
            <ul className="divide-y divide-[rgb(var(--t-brass)/0.12)]">
              {INDUSTRIES.map((b) => (
                <BenchRow key={b.ticker} ticker={b.ticker} label={b.label} row={bench.get(b.ticker)} mix={industryMix.get(b.ticker) ?? {}} />
              ))}
            </ul>
          </section>
        </div>

        {breakouts.length > 0 && (
          <section className="mb-8">
            <h2 className="text-[11px] uppercase tracking-wide text-brass/70 font-[var(--font-oswald)] mb-2">
              Turns this week
              <span className="normal-case tracking-normal font-mono text-parchment/40"> · {breakouts.length} names, latest {breakouts.reduce((m, c) => (c.as_of > m ? c.as_of : m), '').slice(5)}</span>
            </h2>
            <ul className="rounded-lg border border-[rgb(var(--t-brass)/0.12)] divide-y divide-[rgb(var(--t-brass)/0.12)]">
              {TURN_PHASES.map((p) => {
                const list = breakouts.filter((c) => c.to_phase === p);
                if (!list.length) return null;
                return (
                  <li key={p} className="flex flex-col sm:flex-row sm:items-baseline gap-1.5 sm:gap-3 px-3 py-2">
                    <span className="flex items-center gap-2 shrink-0 sm:w-40">
                      <PhaseChip phase={p} small />
                      <span className="text-[11px] font-mono text-parchment/45">{list.length}</span>
                    </span>
                    <span className="flex flex-wrap gap-x-3 gap-y-1 text-xs font-mono">
                      {list.slice(0, TURN_CAP).map((c) => (
                        <Link key={`${c.ticker}-${c.as_of}`} href={`/tickers/${c.ticker}`} title={`${c.from_phase ? PHASE_LABEL[c.from_phase] : 'new'} → ${PHASE_LABEL[c.to_phase]} on ${c.as_of}`} className="text-brass hover:underline">
                          ${c.ticker}
                        </Link>
                      ))}
                      {list.length > TURN_CAP && <span className="text-parchment/40">+{list.length - TURN_CAP}</span>}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        <section id="names">
          <div className="flex items-baseline justify-between gap-3 mb-3">
            <h2 className="text-[11px] uppercase tracking-wide text-brass/70 font-[var(--font-oswald)]">
              Names by phase{filter ? ` · ${BENCHMARK_BY_TICKER.get(filter)?.label} (${filter})` : ''}
            </h2>
            {filter && (
              <Link href="/sectors#names" className="text-xs text-brass hover:underline">
                Show all
              </Link>
            )}
          </div>
          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {PHASES.map((p) => {
              const list = byPhase.get(p)!;
              return (
                <div key={p} className="rounded-lg border border-[rgb(var(--t-brass)/0.12)] p-3">
                  <div className="flex items-center justify-between mb-2">
                    <PhaseChip phase={p} small />
                    <span className="text-[11px] font-mono text-parchment/45">{list.length}</span>
                  </div>
                  <ul className="space-y-0.5">
                    {list.slice(0, NAME_CAP).map((n, i) => (
                      <li key={n.ticker} className={`${i >= NAME_CAP_MOBILE ? 'hidden sm:flex' : 'flex'} items-baseline justify-between text-xs font-mono`}>
                        <Link href={`/tickers/${n.ticker}`} className="text-parchment/85 hover:text-brass">
                          ${n.ticker}
                        </Link>
                        <span className={(n.metrics.r20 ?? 0) >= 0 ? 'text-bull/80' : 'text-bear/80'}>{fmt(n.metrics.r20)}</span>
                      </li>
                    ))}
                  </ul>
                  {list.length > NAME_CAP_MOBILE && <div className="mt-1 text-[11px] text-parchment/40 sm:hidden">+{list.length - NAME_CAP_MOBILE} more</div>}
                  {list.length > NAME_CAP && <div className="mt-1 text-[11px] text-parchment/40 hidden sm:block">+{list.length - NAME_CAP} more</div>}
                </div>
              );
            })}
          </div>
          <p className="mt-4 text-[11px] text-parchment/40">
            Phase is mechanical: 20/50/200-day averages, slope of the 50-day, distance from the 60-day high and low, all scaled to each chart&apos;s own volatility. 1-month return shown. Not advice.
          </p>
        </section>
      </main>
    </div>
  );
}
