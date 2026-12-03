import Link from 'next/link';
import { getStack } from '@/lib/technicals/read';
import { PHASE_BLURB } from '@/lib/technicals/phase';
import { PhaseChip } from './phase-chip';

const fmt = (x: number | null | undefined) => (x == null ? '—' : `${x >= 0 ? '+' : ''}${x.toFixed(1)}%`);

function netLabel(net: number): { text: string; cls: string } {
  if (net >= 1.2) return { text: 'Strong tailwinds', cls: 'text-bull' };
  if (net >= 0.4) return { text: 'Tailwinds', cls: 'text-bull' };
  if (net > -0.4) return { text: 'Mixed', cls: 'text-parchment/70' };
  if (net > -1.2) return { text: 'Headwinds', cls: 'text-bear' };
  return { text: 'Strong headwinds', cls: 'text-bear' };
}

/** Market → sector → industry → name, each with its trend phase. Server component. */
export async function HeadwindsCard({ ticker }: { ticker: string }) {
  const stack = await getStack(ticker).catch(() => null);
  if (!stack || !stack.self) return null;
  const { tiers, net, self } = stack;
  const nl = net == null ? null : netLabel(net);
  const m = self.metrics;

  return (
    <section className="mb-8 rounded-lg border border-[rgb(var(--t-brass)/0.18)] bg-surface p-4">
      <div className="flex items-baseline justify-between gap-3 mb-1">
        <h2 className="text-[11px] uppercase tracking-wide text-brass/70 font-[var(--font-oswald)]">Tape</h2>
        <span className="text-[11px] font-mono text-parchment/55">as of {self.as_of}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2 mb-1">
        <PhaseChip phase={self.phase} />
        {nl && <span className={`text-sm font-medium ${nl.cls}`}>{nl.text}</span>}
        {self.phase_since && self.prev_phase && (
          <span className="text-[11px] font-mono text-parchment/50">since {self.phase_since}</span>
        )}
      </div>
      <p className="text-xs text-parchment/60 mb-3">{PHASE_BLURB[self.phase]}</p>

      <ul className="divide-y divide-[rgb(var(--t-brass)/0.12)] mb-3">
        {tiers.map((x) => (
          <li key={x.tier} className="flex items-center justify-between gap-3 py-1.5">
            <span className="flex items-baseline gap-2 min-w-0">
              <span className="text-[10px] uppercase tracking-wide text-parchment/45 w-14 shrink-0">{x.tier}</span>
              <span className="text-sm text-parchment/85 truncate">
                {x.tier === 'Name' ? x.label : `${x.label} `}
                {x.tier !== 'Name' && <span className="text-parchment/45 font-mono text-xs">{x.ticker}</span>}
              </span>
            </span>
            <span className="flex items-center gap-3 shrink-0">
              <span className="hidden sm:inline text-[11px] font-mono text-parchment/50">
                {x.row ? `vs 50d ${fmt(x.row.metrics.d50)}` : ''}
              </span>
              {x.row ? <PhaseChip phase={x.row.phase} small /> : <span className="text-[11px] text-parchment/40">—</span>}
            </span>
          </li>
        ))}
      </ul>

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
      <Link href="/sectors" className="inline-block mt-3 text-xs text-brass hover:underline">
        All sectors and phases →
      </Link>
    </section>
  );
}
