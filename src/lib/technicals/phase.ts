// Trend phase: a cheap, deterministic, price-only read of where a chart sits in its
// cycle. No LLM, no paid data: one year of daily bars per symbol, once a day.
//
//   Bottoming → Breaking out → Running → Topping → Rolling over → Dropping → Bottoming
//                         … and Crabbing when there is no trend at all.
//
// Thresholds are scaled by the symbol's own volatility (k = typical 20-session move),
// so a 6% wiggle reads as noise on a miner and as a real move on a utility.

export const PHASES = [
  'breaking_out',
  'running',
  'topping',
  'crabbing',
  'rolling_over',
  'dropping',
  'bottoming',
] as const;
export type Phase = (typeof PHASES)[number];

export const PHASE_LABEL: Record<Phase, string> = {
  breaking_out: 'Breaking out',
  running: 'Running',
  topping: 'Topping',
  crabbing: 'Crabbing',
  rolling_over: 'Rolling over',
  dropping: 'Dropping',
  bottoming: 'Bottoming',
};

export const PHASE_BLURB: Record<Phase, string> = {
  breaking_out: 'Just cleared its prior range high after a base.',
  running: 'Higher highs, above rising averages.',
  topping: 'Still in an uptrend, but momentum has stalled below the high.',
  crabbing: 'Sideways. No trend either way.',
  rolling_over: 'Uptrend broken: lost its 50-day while the trend was still up.',
  dropping: 'Lower lows, below falling averages.',
  bottoming: 'Downtrend losing steam: off the lows and holding.',
};

// Tailwind (+) / headwind (−) weight, used when stacking market → sector → name.
export const PHASE_SCORE: Record<Phase, number> = {
  breaking_out: 2,
  running: 2,
  topping: 0.5,
  crabbing: 0,
  bottoming: -0.5,
  rolling_over: -1,
  dropping: -2,
};

export interface Bars {
  /** ISO dates (YYYY-MM-DD), oldest → newest. */
  d: string[];
  c: number[];
  h?: number[];
  l?: number[];
  v?: number[];
}

export interface PhaseMetrics {
  close: number;
  d20: number | null; // % vs 20-day SMA
  d50: number | null;
  d200: number | null;
  slope50: number | null; // % change of the 50-day SMA over 10 sessions
  r20: number | null; // 20-session return %
  r60: number | null;
  offHigh: number; // % below 252-session high (≤0)
  offLow: number; // % above 252-session low (≥0)
  sinceHigh60: number; // sessions since the 60-session closing high
  sinceLow60: number;
  k: number; // typical 20-session move, % (vol scale)
  volRatio: number | null; // 5-day avg volume / 50-day avg volume
}

export interface PhaseResult {
  phase: Phase;
  score: number;
  asOf: string;
  metrics: PhaseMetrics;
}

const sma = (a: number[], n: number, end = a.length) =>
  end >= n ? a.slice(end - n, end).reduce((s, x) => s + x, 0) / n : null;
const pct = (a: number, b: number | null) => (b ? (a / b - 1) * 100 : null);
const round = (x: number | null, p = 2) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** p) / 10 ** p);

/** Minimum history to say anything. Under 200 bars the 200-day term is dropped. */
export const MIN_BARS = 60;

export function classifyPhase(bars: Bars): PhaseResult | null {
  const c = bars.c;
  const n = c.length;
  if (n < MIN_BARS) return null;
  const last = c[n - 1];

  const s20 = sma(c, 20), s50 = sma(c, 50), s200 = sma(c, 200);
  const s50prev = sma(c, 50, n - 10);
  const slope50 = s50 && s50prev ? (s50 / s50prev - 1) * 100 : null;

  // Volatility scale: stdev of daily log returns over 60 sessions × √20.
  const rets: number[] = [];
  for (let i = Math.max(1, n - 60); i < n; i++) rets.push(Math.log(c[i] / c[i - 1]));
  const mu = rets.reduce((s, x) => s + x, 0) / rets.length;
  const sd = Math.sqrt(rets.reduce((s, x) => s + (x - mu) ** 2, 0) / rets.length);
  const k = Math.max(sd * Math.sqrt(20) * 100, 1.5); // floor so ultra-calm ETFs don't hair-trigger

  const w60 = c.slice(-60);
  const hi60 = Math.max(...w60), lo60 = Math.min(...w60);
  const sinceHigh60 = 59 - w60.lastIndexOf(hi60);
  const sinceLow60 = 59 - w60.lastIndexOf(lo60);
  const w252 = c.slice(-252);
  const hi = Math.max(...w252), lo = Math.min(...w252);

  const r20 = n > 20 ? (last / c[n - 21] - 1) * 100 : null;
  const r60 = n > 60 ? (last / c[n - 61] - 1) * 100 : null;

  let volRatio: number | null = null;
  if (bars.v && bars.v.length === n && n >= 50) {
    const v5 = sma(bars.v, 5), v50 = sma(bars.v, 50);
    volRatio = v5 && v50 ? v5 / v50 : null;
  }

  const metrics: PhaseMetrics = {
    close: last,
    d20: round(pct(last, s20)),
    d50: round(pct(last, s50)),
    d200: round(pct(last, s200)),
    slope50: round(slope50),
    r20: round(r20),
    r60: round(r60),
    offHigh: round((last / hi - 1) * 100)!,
    offLow: round((last / lo - 1) * 100)!,
    sinceHigh60,
    sinceLow60,
    k: round(k)!,
    volRatio: round(volRatio),
  };

  const phase = decide(c, metrics, { s20, s50, s200, slope50 });
  return { phase, score: PHASE_SCORE[phase], asOf: bars.d[n - 1], metrics };
}

function decide(
  c: number[],
  m: PhaseMetrics,
  x: { s20: number | null; s50: number | null; s200: number | null; slope50: number | null },
): Phase {
  const n = c.length;
  const last = c[n - 1];
  const { k } = m;
  const { s20, s50, s200 } = x;
  const slope = x.slope50 ?? 0;
  // A 50-day "moving" means it travelled more than ~15% of a typical month's move in 10 sessions.
  const flat = Math.abs(slope) < k * 0.15;
  const above50 = s50 != null && last > s50;
  const longUp = s200 == null ? (m.r60 ?? 0) > 0 : (s50 ?? 0) > s200;

  // 1. Breaking out: a fresh closing high over the prior ~55-session range, where that
  //    range high was set at least 15 sessions earlier (a base, not an extension), and
  //    the move isn't already stretched.
  if (n >= 65) {
    const prior = c.slice(n - 60, n - 5);
    const priorHi = Math.max(...prior);
    const priorHiAge = prior.length - 1 - prior.lastIndexOf(priorHi); // sessions before the window end
    const recentHi = Math.max(...c.slice(n - 5));
    if (recentHi > priorHi && last >= priorHi * (1 - k / 400) && priorHiAge >= 10 && (m.d50 ?? 0) < 2.5 * k) {
      return 'breaking_out';
    }
  }

  // 2. Strong trends, judged by fresh extremes + MA stack.
  if (m.sinceHigh60 <= 5 && s20 != null && s50 != null && last > s20 && s20 > s50 && slope > 0) return 'running';
  if (m.sinceLow60 <= 5 && s20 != null && s50 != null && last < s20 && s20 < s50 && slope < 0) return 'dropping';

  // 3. No trend: flat 50-day and price hugging it.
  if (flat && Math.abs(m.d50 ?? 0) < k * 0.6) return 'crabbing';

  // 4. Above a rising 50-day: running, or stalling under the high.
  if (above50 && slope > 0) {
    const stalled = m.sinceHigh60 >= 10 && (m.r20 ?? 0) < k * 0.25;
    return stalled ? 'topping' : 'running';
  }
  // 5. Below the 50-day while the bigger trend is still up = the uptrend cracking,
  //    until it's fallen far enough under the 50-day to just be falling.
  if (!above50 && longUp) {
    const broken = slope < 0 && ((m.d50 ?? 0) < -1.5 * k || (m.d200 ?? 0) < -0.5 * k);
    return broken ? 'dropping' : 'rolling_over';
  }
  // 6. Below the 50-day in a downtrend: still dropping, or basing off the low.
  if (!above50) {
    // Basing = off the low and back over the 20-day, either for a while or with a strong bounce.
    const over20 = s20 != null && last > s20;
    const basing = slope >= 0 || (over20 && (m.sinceLow60 >= 10 || (m.sinceLow60 >= 5 && (m.d20 ?? 0) > 0.25 * k)));
    return basing ? 'bottoming' : 'dropping';
  }
  // 7. Back above a falling 50-day: repair underway.
  if (above50 && slope <= 0) return 'bottoming';
  return 'crabbing';
}

/** Net headwind (−) / tailwind (+) across tiers, weighted toward the name itself. */
export function stackScore(tiers: Array<{ weight: number; phase: Phase | null; score?: number | null }>): number | null {
  // A tier contributes its phase score, or an explicit score (narrative/memetics); tiers with neither are skipped.
  const val = (t: (typeof tiers)[number]) => (t.phase ? PHASE_SCORE[t.phase] : t.score ?? null);
  const live = tiers.filter((t) => val(t) != null);
  if (!live.length) return null;
  const w = live.reduce((s, t) => s + t.weight, 0);
  return Math.round((live.reduce((s, t) => s + t.weight * val(t)!, 0) / w) * 100) / 100;
}
