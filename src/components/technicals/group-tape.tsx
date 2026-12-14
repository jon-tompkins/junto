import Link from 'next/link';
import { PhaseChip } from './phase-chip';
import { countText, leanSign, type TapeName, type TapeRead, type Turn } from '@/lib/technicals/group-tape';
import { PHASE_LABEL } from '@/lib/technicals/phase';

const LEAN_TEXT = (net: number | null) => (net == null || Math.abs(net) < 0.15 ? 'text-parchment/60' : net > 0 ? 'text-bull' : 'text-bear');
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

export function VerdictTag({ verdict }: { verdict: TapeRead['verdict'] }) {
  if (!verdict) return null;
  return verdict === 'against' ? (
    <span className="text-[10px] font-mono text-amber-400 whitespace-nowrap" title="The accounts lean one way while price trends the other">
      fighting the trend
    </span>
  ) : (
    <span className="text-[10px] font-mono text-parchment/45 whitespace-nowrap" title="The accounts lean the way price is trending">
      with the trend
    </span>
  );
}

export function LeanText({ read }: { read: Pick<TapeRead, 'lean' | 'bulls' | 'bears' | 'voices'> }) {
  if (!read.lean) return <span className="text-parchment/40">few live calls</span>;
  return (
    <span className={LEAN_TEXT(leanSign(read.lean))} title={`${read.voices} accounts with live calls: ${countText(read)}`}>
      {read.lean === 'split' ? 'No clear lean' : cap(read.lean)} <span className="text-parchment/45 font-mono">{read.bulls}–{read.bears}</span>
    </span>
  );
}

/** One line per benchmark: where the chart is, and which way these accounts lean on it. */
export function TapeRows({ reads, names = 0 }: { reads: TapeRead[]; names?: number }) {
  return (
    <ul className="divide-y divide-[rgb(var(--t-brass)/0.1)]">
      {reads.map((r) => (
        <li key={r.etf} className="py-1.5 text-[12px]">
          <div className="flex items-center justify-between gap-2">
            <Link href={`/sectors/${r.etf.toLowerCase()}`} className="min-w-0 truncate text-parchment/85 hover:text-brass">
              {r.label} <span className="text-[10px] font-mono text-parchment/40">{r.etf}</span>
            </Link>
            {r.phase && <PhaseChip phase={r.phase} small />}
          </div>
          <div className="mt-0.5 flex items-center justify-between gap-2 text-[11px]">
            <LeanText read={r} />
            <VerdictTag verdict={r.verdict} />
          </div>
          {names > 0 && r.names.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-x-2.5 gap-y-0.5 text-[11px] font-mono">
              {r.names.slice(0, names).map((n) => (
                <NameLink key={n.t} n={n} />
              ))}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

export function NameLink({ n }: { n: TapeName }) {
  return (
    <Link
      href={`/tickers/${n.t}`}
      className={`${LEAN_TEXT(n.net)} hover:underline`}
      title={`${n.voices} ${n.voices === 1 ? 'account' : 'accounts'}${n.phase ? ` · chart ${PHASE_LABEL[n.phase].toLowerCase()}` : ''}`}
    >
      ${n.t}
    </Link>
  );
}

export interface JuntoTape {
  asOf: string | null;
  reads: TapeRead[];
  against: TapeName[];
  turns: Turn[];
}

/** The junto page's section: sector reads, calls against their own chart, charts that just turned. */
export function JuntoTapeSection({ tape }: { tape: JuntoTape }) {
  if (!tape.reads.length) return null;
  return (
    <section className="mb-10">
      <h2 className="text-xs font-semibold text-parchment/60 uppercase tracking-wider mb-1 font-[var(--font-oswald)]">Versus the tape</h2>
      <p className="text-xs text-parchment/50 mb-3">
        Which way members lean in each sector, next to what the chart is doing. Each account counts once.
        {tape.asOf && <span className="font-mono"> Closes as of {tape.asOf}.</span>}
      </p>
      <div className="grid sm:grid-cols-2 gap-3">
        <div className="min-w-0 bg-surface border border-[rgb(var(--t-brass)/0.18)] rounded px-4 py-2">
          <TapeRows reads={tape.reads} names={5} />
        </div>
        <div className="min-w-0 space-y-3">
          {tape.against.length > 0 && (
            <div className="bg-surface border border-[rgb(var(--t-brass)/0.18)] rounded px-4 py-3">
              <h3 className="text-[11px] text-parchment/60 mb-2">Calls against the chart</h3>
              <ul className="space-y-1.5 text-xs">
                {tape.against.map((n) => (
                  <li key={n.t} className="flex items-center justify-between gap-2">
                    <span className="font-mono">
                      <NameLink n={n} /> <span className="text-parchment/45">{n.net > 0 ? 'bullish' : 'bearish'} · {n.voices} accounts</span>
                    </span>
                    {n.phase && <PhaseChip phase={n.phase} small />}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {tape.turns.length > 0 && (
            <div className="bg-surface border border-[rgb(var(--t-brass)/0.18)] rounded px-4 py-3">
              <h3 className="text-[11px] text-parchment/60 mb-2">Charts that just turned</h3>
              <ul className="space-y-1.5 text-xs">
                {tape.turns.map((x) => (
                  <li key={x.t} className="flex items-center justify-between gap-2">
                    <span className="font-mono">
                      <NameLink n={x} /> <span className="text-parchment/45">{x.since.slice(5)}</span>
                    </span>
                    <PhaseChip phase={x.phase} small />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
