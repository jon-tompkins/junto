// Compact chart series stored on ticker_technicals.series by the daily refresh, so
// pages draw the Tape/sector charts without fetching any price data on render.
import { classifyPhase, PHASES, type Bars, type Phase } from './phase';

export interface PhaseSeries {
  /** ISO dates, oldest → newest. */
  d: string[];
  c: number[];
  s20: Array<number | null>;
  s50: Array<number | null>;
  s200: Array<number | null>;
  /** Index into PHASES for that day's phase, or null when there wasn't enough history. */
  p: Array<number | null>;
}

export const SERIES_LEN = 252;

const sig = (x: number) => Number(x.toPrecision(6));

/** Trailing SMA at each index (null until `n` bars are available). */
export function rollingSma(c: number[], n: number): Array<number | null> {
  const out: Array<number | null> = new Array(c.length).fill(null);
  let sum = 0;
  for (let i = 0; i < c.length; i++) {
    sum += c[i];
    if (i >= n) sum -= c[i - n];
    if (i >= n - 1) out[i] = sum / n;
  }
  return out;
}

/** Last `len` sessions of closes + averages + the phase the classifier would have read each day. */
export function buildSeries(bars: Bars, len = SERIES_LEN): PhaseSeries | null {
  const n = bars.c.length;
  if (n < 2) return null;
  const start = Math.max(0, n - len);
  const s20 = rollingSma(bars.c, 20), s50 = rollingSma(bars.c, 50), s200 = rollingSma(bars.c, 200);
  const out: PhaseSeries = { d: [], c: [], s20: [], s50: [], s200: [], p: [] };
  for (let i = start; i < n; i++) {
    out.d.push(bars.d[i]);
    out.c.push(sig(bars.c[i]));
    out.s20.push(s20[i] == null ? null : sig(s20[i]!));
    out.s50.push(s50[i] == null ? null : sig(s50[i]!));
    out.s200.push(s200[i] == null ? null : sig(s200[i]!));
    const r = classifyPhase({ d: bars.d.slice(0, i + 1), c: bars.c.slice(0, i + 1), v: bars.v?.length === n ? bars.v.slice(0, i + 1) : undefined });
    out.p.push(r ? PHASES.indexOf(r.phase) : null);
  }
  return out;
}

export function phaseAt(s: PhaseSeries, i: number): Phase | null {
  const k = s.p[i];
  return k == null ? null : PHASES[k] ?? null;
}

/** Consecutive runs of the same phase: [{phase, from, to}] (inclusive indices). */
export function phaseRuns(s: PhaseSeries): Array<{ phase: Phase; from: number; to: number }> {
  const runs: Array<{ phase: Phase; from: number; to: number }> = [];
  for (let i = 0; i < s.p.length; i++) {
    const ph = phaseAt(s, i);
    if (!ph) continue;
    const last = runs[runs.length - 1];
    if (last && last.phase === ph && last.to === i - 1) last.to = i;
    else runs.push({ phase: ph, from: i, to: i });
  }
  return runs;
}
