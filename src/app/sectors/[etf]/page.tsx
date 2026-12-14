import { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { TopNav } from '@/components/top-nav';
import { PhaseChip, PHASE_TEXT } from '@/components/technicals/phase-chip';
import { getBenchmarkPage, getSeries, type TechRow } from '@/lib/technicals/read';
import { LeanText, NameLink, VerdictTag } from '@/components/technicals/group-tape';
import { groupsOnEtf } from '@/lib/technicals/group-tape-load';
import { PhaseChart } from '@/components/technicals/phase-chart';
import { PHASES, PHASE_LABEL, PHASE_BLURB, type Phase } from '@/lib/technicals/phase';
import { BENCHMARKS, BENCHMARK_BY_TICKER, type Benchmark } from '@/lib/technicals/universe';

export const revalidate = 3600;

const NON_EQUITY = new Set(['GLD', 'SLV', 'USO', 'TLT', 'BTC']);
const fmt = (x: number | null | undefined) => (x == null ? '—' : `${x >= 0 ? '+' : ''}${x.toFixed(1)}%`);
const TURN_PHASES: Phase[] = ['breaking_out', 'bottoming', 'rolling_over', 'dropping', 'running', 'topping', 'crabbing'];

/** "Semiconductor stocks", "Bitcoin & crypto", "Gold". Used in titles. */
function noun(b: Benchmark): string {
  if (b.ticker === 'BTC') return 'Crypto';
  if (b.tier === 'market') return `${b.label} sectors`;
  if (NON_EQUITY.has(b.ticker)) return b.label;
  return `${b.label} stocks`;
}

const lookup = (etf: string) => BENCHMARK_BY_TICKER.get(etf.toUpperCase()) ?? null;

export async function generateMetadata({ params }: { params: Promise<{ etf: string }> }): Promise<Metadata> {
  const { etf } = await params;
  const b = lookup(etf);
  if (!b) return {};
  const page = await getBenchmarkPage(b.ticker).catch(() => null);
  const phase = page?.self ? PHASE_LABEL[page.self.phase] : null;
  const counts = new Map<Phase, number>();
  for (const m of page?.members ?? []) counts.set(m.phase, (counts.get(m.phase) ?? 0) + 1);
  const n = page?.members.length ?? 0;
  const what = page?.membersAreEtfs ? 'sectors and industries' : 'tracked names';
  const split = PHASES.filter((p) => counts.get(p)).map((p) => `${counts.get(p)} ${PHASE_LABEL[p].toLowerCase()}`).join(', ');
  return {
    title: `${noun(b)} breaking out, topping or bottoming: ${b.label} (${b.ticker}) trend phase`,
    description:
      `${b.label} (${b.ticker}) is ${phase ? phase.toLowerCase() : 'tracked'} on its daily chart.` +
      (n ? ` ${n} ${what}: ${split}.` : '') +
      ' Price-only trend phases refreshed after every close, plus this week’s turns.',
    alternates: { canonical: `https://www.myjunto.xyz/sectors/${b.ticker.toLowerCase()}` },
  };
}

function MetricGrid({ row }: { row: TechRow }) {
  const m = row.metrics;
  return (
    <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 text-[11px] font-mono">
      {[
        ['vs 50d', fmt(m.d50)],
        ['vs 200d', fmt(m.d200)],
        ['1m', fmt(m.r20)],
        ['3m', fmt(m.r60)],
        ['off high', fmt(m.offHigh)],
        ['off low', fmt(m.offLow)],
      ].map(([k, v]) => (
        <div key={k} className="rounded bg-ink/40 px-2 py-1">
          <div className="text-parchment/45">{k}</div>
          <div className="text-parchment/85">{v}</div>
        </div>
      ))}
    </div>
  );
}

export default async function BenchmarkPage({ params }: { params: Promise<{ etf: string }> }) {
  const { etf } = await params;
  const b = lookup(etf);
  if (!b) notFound();
  const [page, series, groups] = await Promise.all([
    getBenchmarkPage(b.ticker).catch(() => null),
    getSeries(b.ticker),
    groupsOnEtf(b.ticker).catch(() => []),
  ]);
  if (!page) notFound();
  const { self, members, membersAreEtfs, changes } = page;

  const byPhase = new Map<Phase, TechRow[]>(PHASES.map((p) => [p, []]));
  for (const m of members) byPhase.get(m.phase)!.push(m);
  for (const list of byPhase.values()) list.sort((a, c) => (c.metrics.r20 ?? 0) - (a.metrics.r20 ?? 0));
  const total = members.length;
  const href = (t: string) => (membersAreEtfs ? `/sectors/${t.toLowerCase()}` : `/tickers/${t}`);
  const label = (t: string) => (membersAreEtfs ? BENCHMARK_BY_TICKER.get(t)?.label ?? t : `$${t}`);
  const related = BENCHMARKS.filter((x) => x.tier === b.tier && x.ticker !== b.ticker);

  return (
    <div className="skin-folio min-h-screen bg-ink text-parchment">
      <TopNav />
      <main className="max-w-5xl mx-auto px-5 py-8">
        <nav className="text-xs text-parchment/50 mb-3">
          <Link href="/sectors" className="text-brass hover:underline">
            Sectors
          </Link>{' '}
          / <span className="capitalize">{b.tier}</span>
        </nav>
        <h1 className="text-2xl md:text-3xl font-semibold mb-1">
          {b.label} <span className="text-parchment/45 font-mono text-xl">{b.ticker}</span>
        </h1>
        <p className="text-sm text-parchment/55 mb-6">
          Trend phase of the {b.tier === 'market' ? 'benchmark' : `${b.tier} ETF`} and of every{' '}
          {membersAreEtfs ? 'sector and industry ETF' : 'name our analysts cover inside it'}, from price alone, refreshed after each close.
          {self && <span className="font-mono"> As of {self.as_of}.</span>}
        </p>

        <section className="mb-8 rounded-lg border border-[rgb(var(--t-brass)/0.18)] bg-surface p-4">
          {self ? (
            <>
              <div className="flex flex-wrap items-center gap-2 mb-1">
                <PhaseChip phase={self.phase} />
                {self.phase_since && self.prev_phase && (
                  <span className="text-[11px] font-mono text-parchment/50">
                    since {self.phase_since} (was {PHASE_LABEL[self.prev_phase]})
                  </span>
                )}
              </div>
              <p className="text-xs text-parchment/60 mb-3">{PHASE_BLURB[self.phase]}</p>
              {series && <PhaseChart series={series} className="mb-4" />}
              <MetricGrid row={self} />
            </>
          ) : (
            <p className="text-sm text-parchment/55">No price read yet for {b.ticker}.</p>
          )}
          {total > 0 && (
            <div className="mt-4">
              <div className="flex items-baseline justify-between text-[11px] text-parchment/50 mb-1">
                <span>
                  {total} {membersAreEtfs ? 'sector & industry ETFs' : 'tracked names'} by phase
                </span>
              </div>
              <div className="flex h-2 rounded overflow-hidden">
                {PHASES.filter((p) => byPhase.get(p)!.length).map((p) => (
                  <div
                    key={p}
                    className={`${PHASE_TEXT[p]} bg-current opacity-70`}
                    style={{ width: `${(byPhase.get(p)!.length / total) * 100}%` }}
                    title={`${byPhase.get(p)!.length} ${PHASE_LABEL[p]}`}
                  />
                ))}
              </div>
              <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] font-mono">
                {PHASES.filter((p) => byPhase.get(p)!.length).map((p) => (
                  <span key={p} className={PHASE_TEXT[p]}>
                    {PHASE_LABEL[p]} {byPhase.get(p)!.length}
                  </span>
                ))}
              </div>
            </div>
          )}
        </section>

        {groups.length > 0 && (
          <section className="mb-8">
            <h2 className="text-[11px] uppercase tracking-wide text-brass/70 font-[var(--font-oswald)] mb-1">Smart money here</h2>
            <p className="text-xs text-parchment/55 mb-2">
              How our{' '}
              <Link href="/pods" className="text-brass hover:underline">
                pods and smart-money juntos
              </Link>{' '}
              lean on {b.label}, bulls–bears, one vote per account on calls from the last 30 days.
            </p>
            <ul className="rounded-lg border border-[rgb(var(--t-brass)/0.12)] divide-y divide-[rgb(var(--t-brass)/0.12)]">
              {groups.map((g) => (
                <li key={g.juntoId} className="grid sm:grid-cols-[13rem_15rem_1fr] gap-x-3 gap-y-1 items-baseline px-3 py-2 text-xs">
                  <Link href={`/junto/${g.juntoId}`} className={`hover:text-brass ${g.read.home ? 'text-parchment font-medium' : 'text-parchment/80'}`}>
                    {g.label}
                    {g.kind === 'pod' ? ' pod' : ''}
                  </Link>
                  <span className="flex items-baseline gap-2">
                    <LeanText read={g.read} />
                    <VerdictTag verdict={g.read.verdict} />
                  </span>
                  <span className="flex flex-wrap gap-x-2.5 gap-y-0.5 font-mono text-[11px] min-w-0">
                    {g.read.names.slice(0, 6).map((n) => (
                      <NameLink key={n.t} n={n} />
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {changes.length > 0 && (
          <section className="mb-8">
            <h2 className="text-[11px] uppercase tracking-wide text-brass/70 font-[var(--font-oswald)] mb-2">
              Turns in the last 2 weeks <span className="normal-case tracking-normal font-mono text-parchment/40">· {changes.length}</span>
            </h2>
            <ul className="rounded-lg border border-[rgb(var(--t-brass)/0.12)] divide-y divide-[rgb(var(--t-brass)/0.12)]">
              {TURN_PHASES.map((p) => {
                const list = changes.filter((c) => c.to_phase === p);
                if (!list.length) return null;
                return (
                  <li key={p} className="flex flex-col sm:flex-row sm:items-baseline gap-1.5 sm:gap-3 px-3 py-2">
                    <span className="flex items-center gap-2 shrink-0 sm:w-40">
                      <PhaseChip phase={p} small />
                      <span className="text-[11px] font-mono text-parchment/45">{list.length}</span>
                    </span>
                    <span className="flex flex-wrap gap-x-3 gap-y-1 text-xs font-mono">
                      {list.map((c) => (
                        <Link
                          key={`${c.ticker}-${c.as_of}`}
                          href={href(c.ticker)}
                          title={`${c.from_phase ? PHASE_LABEL[c.from_phase] : 'new'} → ${PHASE_LABEL[c.to_phase]} on ${c.as_of}`}
                          className="text-brass hover:underline"
                        >
                          {label(c.ticker)} <span className="text-parchment/35">{c.as_of.slice(5)}</span>
                        </Link>
                      ))}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        <section className="mb-8">
          <h2 className="text-[11px] uppercase tracking-wide text-brass/70 font-[var(--font-oswald)] mb-3">
            {membersAreEtfs ? 'Sectors & industries by phase' : 'Names by phase'}
          </h2>
          {total === 0 ? (
            <p className="text-sm text-parchment/55">No tracked names map to {b.label} yet.</p>
          ) : (
            <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {PHASES.filter((p) => byPhase.get(p)!.length).map((p) => {
                const list = byPhase.get(p)!;
                return (
                  <div key={p} className="rounded-lg border border-[rgb(var(--t-brass)/0.12)] p-3">
                    <div className="flex items-center justify-between mb-2">
                      <PhaseChip phase={p} small />
                      <span className="text-[11px] font-mono text-parchment/45">{list.length}</span>
                    </div>
                    <ul className="space-y-0.5">
                      {list.map((n) => (
                        <li key={n.ticker} className="flex items-baseline justify-between gap-2 text-xs font-mono">
                          <Link href={href(n.ticker)} className="text-parchment/85 hover:text-brass truncate">
                            {label(n.ticker)}
                          </Link>
                          <span className={(n.metrics.r20 ?? 0) >= 0 ? 'text-bull/80' : 'text-bear/80'}>{fmt(n.metrics.r20)}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </div>
          )}
          <p className="mt-4 text-[11px] text-parchment/40">
            Phase is mechanical: 20/50/200-day averages, slope of the 50-day, distance from the 60-day high and low, all scaled to each chart&apos;s own
            volatility. 1-month return shown. Not advice.
          </p>
        </section>

        {related.length > 0 && (
          <section>
            <h2 className="text-[11px] uppercase tracking-wide text-brass/70 font-[var(--font-oswald)] mb-2">
              Other {b.tier === 'industry' ? 'industries' : b.tier === 'sector' ? 'sectors' : 'markets'}
            </h2>
            <div className="flex flex-wrap gap-x-3 gap-y-1.5 text-xs">
              {related.map((x) => (
                <Link key={x.ticker} href={`/sectors/${x.ticker.toLowerCase()}`} className="text-parchment/70 hover:text-brass">
                  {x.label} <span className="font-mono text-parchment/40">{x.ticker}</span>
                </Link>
              ))}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
