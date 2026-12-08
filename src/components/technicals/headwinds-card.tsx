import Link from 'next/link';
import { getSeries, getStack } from '@/lib/technicals/read';
import { PhaseChart } from './phase-chart';
import { PHASE_BLURB, PHASE_LABEL, PHASE_SCORE } from '@/lib/technicals/phase';
import { MEME_LABEL, NARRATIVE_LABEL, crowdVsTape, type MemeRead, type NarrativeRead } from '@/lib/technicals/sentiment';
import { PhaseChip } from './phase-chip';

function toneCls(score: number | null | undefined) {
  if (score == null || Math.abs(score) < 0.3) return 'border-parchment/20 text-parchment/60';
  return score > 0 ? 'border-bull/40 text-bull' : 'border-bear/40 text-bear';
}

function CrowdChip({ text, score, title }: { text: string; score: number | null | undefined; title: string }) {
  return (
    <span title={title} className={`inline-flex items-center rounded border font-mono whitespace-nowrap px-1 py-0 text-[10px] ${toneCls(score)}`}>
      {text}
    </span>
  );
}

function crowdDetail(tier: string, n: NarrativeRead | null, m: MemeRead | null): string {
  if (tier === 'Narrative' && n) return `${n.bulls} bull · ${n.bears} bear · ${n.live} live`;
  if (tier === 'Memetics' && m) return `${m.active7} active 7d · ${m.new7} new`;
  return '';
}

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
  const [stack, series] = await Promise.all([getStack(ticker).catch(() => null), getSeries(ticker)]);
  if (stack?.insufficient) {
    const px = stack.close;
    return (
      <section className="mb-8 rounded-lg border border-[rgb(var(--t-brass)/0.18)] bg-surface p-4">
        <h2 className="text-[11px] uppercase tracking-wide text-brass/70 font-[var(--font-oswald)] mb-1">Tape</h2>
        <p className="text-sm text-parchment/80">insufficient history</p>
        {px != null && (
          <p className="mt-1 text-sm font-mono text-parchment/90">${px.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
        )}
        <p className="mt-2 text-xs text-parchment/50">Not enough daily bars for a trend phase yet.</p>
      </section>
    );
  }
  if (!stack || !stack.self) return null;
  const { tiers, net, self, narrative, memetics } = stack;
  const nl = net == null ? null : netLabel(net);
  const m = self.metrics;
  const split = crowdVsTape(narrative, PHASE_SCORE[self.phase], PHASE_LABEL[self.phase]);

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
      {split && (
        <div className="mb-3 rounded border border-brass/40 bg-brass/5 px-2.5 py-1.5 text-xs text-parchment/85">
          <span className="mr-1.5 font-mono text-[10px] uppercase tracking-wide text-brass">Crowd vs tape</span>
          {split.text}
        </div>
      )}
      {series && (
        <details open className="group mb-4">
          <summary className="list-none [&::-webkit-details-marker]:hidden cursor-pointer select-none inline-flex items-center gap-1 text-[10px] uppercase tracking-wide text-parchment/45 hover:text-parchment/70 mb-2">
            <span className="inline-block transition-transform group-open:rotate-90">▸</span>
            <span className="group-open:hidden">Show chart</span>
            <span className="hidden group-open:inline">Hide chart</span>
          </summary>
          <PhaseChart series={series} />
        </details>
      )}

      <ul className="divide-y divide-[rgb(var(--t-brass)/0.12)] mb-3">
        {tiers.map((x) => (
          <li key={x.tier} className={`flex items-center${x.tier === 'Narrative' ? ' border-t border-dashed border-[rgb(var(--t-brass)/0.25)]' : ''} justify-between gap-3 py-1.5`}>
            <span className="flex items-baseline gap-2 min-w-0">
              <span className="text-[10px] uppercase tracking-wide text-parchment/45 w-[4.75rem] shrink-0">{x.tier}</span>
              <span className="text-sm text-parchment/85 truncate">
                {x.row && x.tier !== 'Name' ? `${x.label} ` : x.label}
                {x.row && x.tier !== 'Name' && <span className="text-parchment/45 font-mono text-xs">{x.ticker}</span>}
              </span>
            </span>
            <span className="flex items-center gap-3 shrink-0">
              <span className="hidden sm:inline text-[11px] font-mono text-parchment/50">
                {x.row ? `vs 50d ${fmt(x.row.metrics.d50)}` : crowdDetail(x.tier, narrative, memetics)}
              </span>
              {x.tier === 'Narrative' && narrative ? (
                <CrowdChip
                  text={NARRATIVE_LABEL[narrative.state]}
                  score={narrative.score}
                  title="Conviction-weighted stance of tracked analysts who restated it in the last 30 days (news/wire accounts excluded)"
                />
              ) : x.tier === 'Memetics' && memetics ? (
                <CrowdChip
                  text={MEME_LABEL[memetics.state]}
                  score={memetics.score}
                  title="How much attention tracked analysts are paying this week vs the last 30 days. Counts as a tailwind when the crowd is bullish, a headwind when bearish."
                />
              ) : x.row ? (
                <PhaseChip phase={x.row.phase} small />
              ) : (
                <span className="text-[11px] text-parchment/40">—</span>
              )}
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
