// A group of analysts (pod, sector smart-money junto, any junto) read against the tape.
//
// Each member's live calls are rolled up to the sector/industry ETF that stands in for
// the name, then compared with that ETF's trend phase: is the group with the trend or
// fighting it? Pure functions, no LLM. The loader lives in group-tape-load.ts.
//
// One account = one vote per ETF. An account with 30 software calls would otherwise
// outvote five accounts with two each.

import { PHASE_LABEL, PHASE_SCORE, type Phase } from './phase';
import { BENCHMARK_BY_TICKER } from './universe';

export interface GroupCall {
  h: string; // account handle
  t: string; // canonical ticker, upper case
  s: string; // stance
  c: number; // conviction 1..5
}

export interface NameTech {
  phase: Phase;
  prev: Phase | null;
  since: string | null;
  sector: string | null;
  sectorEtf: string | null;
  industryEtf: string | null;
}

export type TechLookup = Record<string, NameTech | undefined>;

export type Lean = 'bullish' | 'leaning bullish' | 'split' | 'leaning bearish' | 'bearish';
/** with = group leans the way price is trending; against = the opposite; null = no clear lean or no clear trend. */
export type Verdict = 'with' | 'against' | null;

export interface TapeName {
  t: string;
  net: number; // −1..+1 across accounts
  voices: number;
  phase: Phase | null;
}

export interface TapeRead {
  etf: string;
  label: string;
  phase: Phase | null;
  since: string | null;
  home: boolean;
  voices: number;
  bulls: number;
  bears: number;
  net: number | null; // null when fewer than MIN_VOICES accounts have a live call
  lean: Lean | null;
  verdict: Verdict;
  accounts: { h: string; net: number }[];
  names: TapeName[];
}

export const MIN_VOICES = 2;
export const LIVE_DAYS = 30;

// Theme words and fund proxies analysts use instead of a listed name. Inverse funds are
// left out on purpose: "bullish SQQQ" is a bearish call and would count backwards.
const PROXY: Record<string, string> = {
  CRYPTO: 'BTC', BITCOIN: 'BTC', ALTCOINS: 'BTC', IBIT: 'BTC', FBTC: 'BTC', ETHA: 'BTC',
  SEMICONDUCTORS: 'SMH', SEMIS: 'SMH', SOXX: 'SMH', SOXL: 'SMH', DRAM: 'SMH', HBM: 'SMH',
  SOFTWARE: 'IGV', CYBERSECURITY: 'CIBR', ROBOTICS: 'BOTZ',
  BIOTECH: 'XBI', IBB: 'XBI', LABU: 'XBI',
  URANIUM: 'URA', URNM: 'URA', URNJ: 'URA',
  GOLD: 'GLD', SILVER: 'SLV', OIL: 'USO', BONDS: 'TLT',
  SPX: 'SPY', ES: 'SPY', NQ: 'QQQ', NDX: 'QQQ', TQQQ: 'QQQ', RUT: 'IWM',
};

// Names whose exchange-filed industry hides what they trade with (Cameco files as
// "Other Metals", Coinbase as "Consumer Services", Strategy and SpaceX as software).
const THEME_NAMES: Record<string, string[]> = {
  URA: ['CCJ', 'UEC', 'NXE', 'DNN', 'UUUU', 'LEU', 'URG', 'EU', 'OKLO', 'SMR', 'NNE', 'KAP'],
  BLOK: ['COIN', 'MSTR', 'MARA', 'RIOT', 'CLSK', 'CIFR', 'WULF', 'IREN', 'HUT', 'BITF', 'CORZ', 'GLXY', 'CRCL', 'BMNR', 'SBET'],
  CIBR: ['PANW', 'CRWD', 'ZS', 'FTNT', 'OKTA', 'CYBR', 'RBRK', 'TENB', 'QLYS', 'VRNS'],
  UFO: ['SPCX', 'RKLB', 'ASTS', 'LUNR', 'RDW', 'PL', 'BKSY'],
  TAN: ['FSLR', 'ENPH', 'RUN', 'SEDG', 'NXT', 'ARRY'],
};
const THEME_OF = new Map(Object.entries(THEME_NAMES).flatMap(([etf, names]) => names.map((n) => [n, etf] as const)));

/** A listed name inside a benchmark, as opposed to the benchmark, a proxy for it, or a theme word. */
const isName = (t: string) => !BENCHMARK_BY_TICKER.has(t) && !PROXY[t];

export type AssetVotes = { equity: number; crypto: number };

/**
 * Whether a recorded call can be read against the chart stored for its symbol. Symbols
 * collide (BEAM the gene editor / the token, AI the theme / C3.ai), and a phase from the
 * wrong chart is worse than no phase.
 */
export function chartMatches(ticker: string, assetClass: string | null, tech: NameTech | undefined, votes: AssetVotes): boolean {
  if (!isName(ticker)) return true;
  if (assetClass === 'sector') return false; // a theme, not the listed name that shares its spelling
  if (!tech) return true;
  // Single labels are noisy (HYPE is sometimes filed as equity), so the equity side needs a majority.
  if (tech.sector === 'Crypto') return votes.equity < Math.max(votes.crypto, 1);
  return !(assetClass === 'crypto' && tech.sector);
}

/** Every benchmark a ticker belongs to, most specific first. Empty when nothing maps. */
export function etfsFor(ticker: string, tech: NameTech | undefined): string[] {
  const t = ticker.toUpperCase();
  const out: string[] = [];
  const add = (e: string | null | undefined) => {
    if (e && BENCHMARK_BY_TICKER.has(e) && !out.includes(e)) out.push(e);
  };
  if (BENCHMARK_BY_TICKER.has(t)) return [t];
  if (PROXY[t]) return [PROXY[t]];
  const theme = THEME_OF.get(t);
  add(theme);
  // The filed industry is the wrong one for these, so it doesn't count as well. Security
  // names are the exception: they really are software.
  if (theme && theme !== 'CIBR') return out;
  if (tech?.sector === 'Crypto') add('BTC');
  add(tech?.industryEtf);
  add(tech?.sectorEtf);
  return out;
}

// The benchmarks a group is *about*, from its label, so the Biotech pod always shows XBI
// even in a week its members mostly argue about software. Labels survive the weekly
// re-clustering; cluster ids don't have to.
const HOME: Array<[RegExp, string[]]> = [
  [/biotech|health/i, ['XBI']],
  [/semis?\b|semiconductor|\bAI\b/i, ['SMH', 'IGV']],
  [/uranium|nuclear/i, ['URA']],
  [/power|utilit/i, ['XLU']],
  [/crypto/i, ['BTC', 'BLOK']],
  [/small.?cap/i, ['IWM']],
  [/\btech\b/i, ['XLK', 'IGV', 'SMH']],
  [/macro|equity/i, ['SPY']],
];

export function homeEtfs(label: string): string[] {
  const out: string[] = [];
  for (const [re, etfs] of HOME) if (re.test(label)) for (const e of etfs) if (!out.includes(e)) out.push(e);
  return out.slice(0, 3);
}

const STANCE: Record<string, number> = { bullish: 1, cautious: -0.3, neutral: 0, bearish: -1 };
const LEAN_MIN = 0.15; // an account inside ±this is mixed, not a bull or a bear; same cut-off as readNarrative

/**
 * The group's lean from its head count, so the word can never disagree with the numbers
 * printed next to it. Needs a margin of two accounts: 3 to 2, or one lone bull, is a split.
 */
export function leanOf(bulls: number, bears: number, voices: number): Lean {
  const margin = bulls - bears;
  if (Math.abs(margin) < MIN_VOICES) return 'split';
  const strong = Math.abs(margin) / voices >= 0.5;
  return margin > 0 ? (strong ? 'bullish' : 'leaning bullish') : strong ? 'bearish' : 'leaning bearish';
}

export const leanSign = (lean: Lean | null): -1 | 0 | 1 => (!lean || lean === 'split' ? 0 : lean.endsWith('bullish') ? 1 : -1);

/** Same trend cut-offs as crowdVsTape: only a real lean against a real trend counts. */
export function verdictOf(lean: Lean | null, phase: Phase | null): Verdict {
  const sign = leanSign(lean);
  if (!sign || !phase) return null;
  const score = PHASE_SCORE[phase];
  const trend = score >= 2 ? 1 : score <= -1 ? -1 : 0;
  if (!trend) return null;
  return sign === trend ? 'with' : 'against';
}

const round = (x: number) => Math.round(x * 100) / 100;

/** Conviction-weighted stance per account, then a plain average across accounts. */
function vote(calls: GroupCall[]): { net: number; bulls: number; bears: number; accounts: { h: string; net: number }[] } {
  const by = new Map<string, { w: number; v: number }>();
  for (const c of calls) {
    const a = by.get(c.h) ?? { w: 0, v: 0 };
    a.w += c.c;
    a.v += STANCE[c.s] * c.c;
    by.set(c.h, a);
  }
  const accounts = [...by].map(([h, a]) => ({ h, net: round(a.v / a.w) })).sort((x, y) => y.net - x.net || x.h.localeCompare(y.h));
  return { bulls: accounts.filter((a) => a.net >= LEAN_MIN).length, bears: accounts.filter((a) => a.net <= -LEAN_MIN).length, net: accounts.length ? round(accounts.reduce((s, a) => s + a.net, 0) / accounts.length) : 0, accounts };
}

const usable = (calls: GroupCall[]) => calls.filter((c) => c.s in STANCE && c.c > 0);

function readOne(etf: string, calls: GroupCall[], tech: TechLookup, home: boolean): TapeRead {
  const { net, bulls, bears, accounts } = vote(calls);
  const enough = accounts.length >= MIN_VOICES;
  const lean = enough ? leanOf(bulls, bears, accounts.length) : null;
  const phase = tech[etf]?.phase ?? null;
  const byName = new Map<string, GroupCall[]>();
  for (const c of calls) {
    if (!isName(c.t)) continue;
    byName.set(c.t, [...(byName.get(c.t) ?? []), c]);
  }
  const names = [...byName]
    .map(([t, cs]) => {
      const v = vote(cs);
      return { t, net: v.net, voices: v.accounts.length, phase: tech[t]?.phase ?? null, conv: Math.max(...cs.map((c) => c.c)) };
    })
    .sort((a, b) => b.voices - a.voices || Math.abs(b.net) * b.conv - Math.abs(a.net) * a.conv || a.t.localeCompare(b.t))
    .map(({ t, net, voices, phase }) => ({ t, net, voices, phase }));
  return {
    etf,
    label: BENCHMARK_BY_TICKER.get(etf)?.label ?? etf,
    phase,
    since: tech[etf]?.since ?? null,
    home,
    voices: accounts.length,
    bulls,
    bears,
    net: enough ? net : null,
    lean,
    verdict: verdictOf(lean, phase),
    accounts,
    names,
  };
}

/** The group's read per benchmark: its home benchmarks first, then the ones most members have calls in. */
export function readGroup(calls: GroupCall[], tech: TechLookup, home: string[] = []): TapeRead[] {
  const buckets = new Map<string, GroupCall[]>(home.map((e) => [e, []]));
  for (const c of usable(calls)) {
    const etf = etfsFor(c.t, tech[c.t])[0]; // most specific only, so a call isn't shown twice
    if (etf) buckets.set(etf, [...(buckets.get(etf) ?? []), c]);
  }
  const size = (r: TapeRead) => r.voices * 100 + Math.min(r.names.length, 99);
  // A broad home benchmark (XLK for a tech group) also owns the calls filed under its industries.
  const reads = [...buckets].map(([etf, cs]) => (home.includes(etf) ? readOn(etf, calls, tech, true) : readOne(etf, cs, tech, false)));
  return reads
    .filter((r) => r.phase && (r.home || r.voices >= MIN_VOICES))
    .sort((a, b) => Number(b.home) - Number(a.home) || (a.home ? home.indexOf(a.etf) - home.indexOf(b.etf) : size(b) - size(a)));
}

/** The group's read on one benchmark, counting every name that belongs to it at any tier. */
export function readOn(etf: string, calls: GroupCall[], tech: TechLookup, home = false): TapeRead {
  return readOne(etf, usable(calls).filter((c) => etfsFor(c.t, tech[c.t]).includes(etf)), tech, home);
}

export interface Turn { t: string; phase: Phase; since: string; voices: number; net: number }

const NEWS: Phase[] = ['breaking_out', 'bottoming', 'rolling_over'];

/** Names the group has live calls on whose chart turned in the last few days. */
export function recentTurns(calls: GroupCall[], tech: TechLookup, now = Date.now(), days = 7): Turn[] {
  const from = new Date(now - days * 864e5).toISOString().slice(0, 10);
  const by = new Map<string, GroupCall[]>();
  for (const c of usable(calls)) if (isName(c.t)) by.set(c.t, [...(by.get(c.t) ?? []), c]);
  const out: Turn[] = [];
  for (const [t, cs] of by) {
    const x = tech[t];
    if (!x?.prev || !x.since || x.since < from || !NEWS.includes(x.phase)) continue;
    const v = vote(cs);
    out.push({ t, phase: x.phase, since: x.since, voices: v.accounts.length, net: v.net });
  }
  return out.sort((a, b) => b.voices - a.voices || b.since.localeCompare(a.since) || a.t.localeCompare(b.t));
}

/** Names at least two accounts lean on, against that name's own trend. */
export function namesAgainst(calls: GroupCall[], tech: TechLookup): TapeName[] {
  const by = new Map<string, GroupCall[]>();
  for (const c of usable(calls)) if (isName(c.t)) by.set(c.t, [...(by.get(c.t) ?? []), c]);
  return [...by]
    .map(([t, cs]) => {
      const v = vote(cs);
      return { t, net: v.net, voices: v.accounts.length, phase: tech[t]?.phase ?? null, lean: leanOf(v.bulls, v.bears, v.accounts.length) };
    })
    .filter((n) => verdictOf(n.lean, n.phase) === 'against')
    .sort((a, b) => b.voices - a.voices || Math.abs(b.net) - Math.abs(a.net) || a.t.localeCompare(b.t))
    .map(({ lean, ...n }) => ({ ...n, net: leanSign(lean) }));
}

// ---------------------------------------------------------------------------
// Dispatch text
// ---------------------------------------------------------------------------

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const shortDate = (iso: string) => `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}`;
const low = (p: Phase) => PHASE_LABEL[p].toLowerCase();

export function countText(r: Pick<TapeRead, 'bulls' | 'bears' | 'voices'>): string {
  const mixed = r.voices - r.bulls - r.bears;
  return [r.bulls && `${r.bulls} bullish`, r.bears && `${r.bears} bearish`, mixed && `${mixed} mixed`].filter(Boolean).join(', ');
}

const LEAN_VERB: Record<Lean, string> = {
  bullish: 'is bullish',
  'leaning bullish': 'leans bullish',
  split: 'has no clear lean',
  'leaning bearish': 'leans bearish',
  bearish: 'is bearish',
};

export interface DispatchTape {
  /** Context for the writer. No dates: the history checker pins dates to accounts. */
  block: string;
  /** Goes last in the prompt: buried mid-prompt, the writer ignores the block. */
  reminder: string;
  /** Appended verbatim after the writer is done, so the numbers are always right. */
  section: string;
}

export function dispatchTape(
  calls: GroupCall[],
  tech: TechLookup,
  opts: { label: string; noun: 'pod' | 'group'; asOf: string | null; now?: number },
): DispatchTape | null {
  const reads = readGroup(calls, tech, homeEtfs(opts.label)).filter((r) => r.home || r.lean).slice(0, 4);
  if (!reads.length) return null;
  const against = namesAgainst(calls, tech).slice(0, 5);
  const turns = recentTurns(calls, tech, opts.now).slice(0, 5);

  const nameCounts = new Map<string, Set<string>>();
  for (const c of calls) if (isName(c.t)) nameCounts.set(c.t, (nameCounts.get(c.t) ?? new Set()).add(c.h));
  const covered = [...nameCounts]
    .filter(([t]) => tech[t])
    .sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0]))
    .slice(0, 40);

  const block = [
    '## TREND PHASES (computed from daily closing prices, not from tweets)',
    ...reads.map((r) => `- ${r.label} (${r.etf}): ${low(r.phase!)}${r.lean ? `; members ${r.lean === 'split' ? 'have no clear lean' : r.lean} (${countText(r)})` : ''}`),
    covered.length ? `Names members cover: ${covered.map(([t]) => `$${t} ${low(tech[t]!.phase)}`).join(', ')}` : '',
    'How to use this: when a call you lead with goes against the trend phase of its name or sector, say so in a few words (for example "while the chart is still dropping"). When it goes with it, mention it only if it matters.',
    'Only state a trend phase that is listed here, in these words. Do not write a separate section about trends or technicals; one is added automatically.',
  ].filter(Boolean).join('\n');

  const reminder =
    'Trend check: for each $TICKER in "What\'s Moving", look it up under TREND PHASES. If the call is bullish and the phase is dropping or rolling over, or the call is bearish and the phase is running or breaking out, add a short clause to that bullet saying so, e.g. "(chart still dropping)". If the ticker is not listed there, say nothing about its trend.';

  const lines = reads.map((r) => {
    const head = `**${r.label} (${r.etf})** ${r.since ? `has been ${low(r.phase!)} since ${shortDate(r.since)}` : `is ${low(r.phase!)}`}.`;
    if (!r.voices) return `- ${head}`;
    if (!r.lean) return `- ${head} Too few live calls here to read the ${opts.noun}.`;
    const tail = r.verdict === 'with' ? ', with the trend' : r.verdict === 'against' ? ', against the trend' : '';
    return `- ${head} The ${opts.noun} ${LEAN_VERB[r.lean]} (${countText(r)})${tail}.`;
  });
  if (against.length) {
    lines.push(`- **Calls against the chart:** ${against.map((n) => `$${n.t} (${n.net > 0 ? 'bullish' : 'bearish'}, chart ${low(n.phase!)})`).join(', ')}.`);
  }
  if (turns.length) {
    lines.push(`- **Charts that just turned:** ${turns.map((x) => `$${x.t} ${low(x.phase)} (${shortDate(x.since)})`).join(', ')}.`);
  }
  const section =
    `**Versus the Tape**\n${lines.join('\n')}\n\n` +
    `*Trend phases come from price alone${opts.asOf ? `, as of the ${shortDate(opts.asOf)} close` : ''}. The ${opts.noun}'s lean counts each account once, on calls restated in the last ${LIVE_DAYS} days. See [all sectors](https://www.myjunto.xyz/sectors).*`;
  return { block, reminder, section };
}
