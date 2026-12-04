// Narrative + memetics tiers for the Tape card. Pure functions over source_positions
// (no LLM, no extra fetches) so they cost nothing and refresh whenever positions do.
//
// Narrative = what the trusted (non-reporter) voices actually say: conviction-weighted
//   stance across positions restated in the last 30 days, −1 (all bear) .. +1 (all bull).
// Memetics  = how much attention the name is getting from those voices right now:
//   share of the 30-day voices active this week (median name ≈ 50%; heating ≥ 80%,
//   cooling ≤ 25%), or new stances this week at ≥ 2× the name's own prior-3-week pace.
//   Attention is direction-less on its own, so its stack score borrows the narrative's
//   sign: heating up behind a bullish crowd is a tailwind, behind a bearish one a headwind.

export interface PositionLite {
  source_id: string;
  stance: string | null;
  conviction: number | null;
  since: string | null; // YYYY-MM-DD the stance was taken
  last_mentioned: string | null; // YYYY-MM-DD
}

export type NarrativeState = 'bullish' | 'leaning_bull' | 'split' | 'leaning_bear' | 'bearish' | 'thin';
export type MemeState = 'heating' | 'steady' | 'cooling' | 'quiet';

export interface NarrativeRead {
  state: NarrativeState;
  net: number | null; // −1..+1
  bulls: number;
  bears: number;
  live: number; // voices restated in 30d
  score: number | null; // −2..+2, same scale as PHASE_SCORE
}

export interface MemeRead {
  state: MemeState;
  active7: number;
  active30: number;
  new7: number;
  score: number | null; // −1..+1 after borrowing the narrative's sign
}

export const NARRATIVE_LABEL: Record<NarrativeState, string> = {
  bullish: 'Bullish',
  leaning_bull: 'Leaning bull',
  split: 'Split',
  leaning_bear: 'Leaning bear',
  bearish: 'Bearish',
  thin: 'Too few voices',
};

export const MEME_LABEL: Record<MemeState, string> = {
  heating: 'Heating up',
  steady: 'Steady',
  cooling: 'Cooling off',
  quiet: 'Quiet',
};

const STANCE_VALUE: Record<string, number> = { bullish: 1, cautious: -0.3, neutral: 0, bearish: -1 };
const day = (now: number, n: number) => new Date(now - n * 864e5).toISOString().slice(0, 10);

export function readNarrative(pos: PositionLite[], now = Date.now()): NarrativeRead {
  const d30 = day(now, 30);
  const live = pos.filter((p) => p.last_mentioned && p.last_mentioned >= d30 && p.stance && p.stance in STANCE_VALUE);
  const bulls = live.filter((p) => p.stance === 'bullish').length;
  const bears = live.filter((p) => p.stance === 'bearish').length;
  if (live.length < 2) return { state: 'thin', net: null, bulls, bears, live: live.length, score: null };
  const w = live.reduce((s, p) => s + (p.conviction || 3), 0);
  const net = Math.round((live.reduce((s, p) => s + STANCE_VALUE[p.stance!] * (p.conviction || 3), 0) / w) * 100) / 100;
  const state: NarrativeState =
    net >= 0.5 ? 'bullish' : net >= 0.15 ? 'leaning_bull' : net > -0.15 ? 'split' : net > -0.5 ? 'leaning_bear' : 'bearish';
  // Fewer than 4 voices: still shown, but its pull on the stack is halved.
  const conf = live.length >= 4 ? 1 : 0.5;
  return { state, net, bulls, bears, live: live.length, score: Math.round(net * 2 * conf * 100) / 100 };
}

export function readMemetics(pos: PositionLite[], narrative: NarrativeRead, now = Date.now()): MemeRead {
  const d7 = day(now, 7), d30 = day(now, 30);
  const active7 = pos.filter((p) => p.last_mentioned && p.last_mentioned >= d7).length;
  const active30 = pos.filter((p) => p.last_mentioned && p.last_mentioned >= d30).length;
  const new7 = pos.filter((p) => p.since && p.since >= d7).length;
  // New stances in days 8–30, as a weekly pace: the name's own baseline.
  const priorPace = (pos.filter((p) => p.since && p.since >= d30 && p.since < d7).length * 7) / 23;
  const share = active7 / Math.max(active30, 1); // universe median ≈ 0.5 (Dec 2026)
  let state: MemeState;
  if (active30 < 2 && new7 < 2) state = 'quiet';
  else if ((active7 >= 3 && share >= 0.8) || (new7 >= 3 && new7 >= 2 * priorPace)) state = 'heating';
  else if (active30 >= 4 && share <= 0.25) state = 'cooling';
  else state = 'steady';
  const heat = state === 'heating' ? 1 : state === 'cooling' ? -1 : 0;
  const dir = narrative.net == null || Math.abs(narrative.net) < 0.15 ? 0 : Math.sign(narrative.net);
  const score = state === 'quiet' ? null : heat * dir;
  return { state, active7, active30, new7, score: score === 0 ? 0 : score };
}

// Crowd vs tape: flag when the analysts and the price trend clearly disagree.
// Only strong splits count: a leaning-or-stronger crowd against a name that is
// rolling over / dropping, or a bearish crowd against one breaking out / running.
export interface Divergence {
  kind: 'crowd_bull_tape_bear' | 'crowd_bear_tape_bull';
  text: string;
}

export function crowdVsTape(narrative: NarrativeRead | null, phaseScore: number | null | undefined, phaseLabel: string): Divergence | null {
  if (!narrative || narrative.net == null || narrative.live < 3 || phaseScore == null) return null;
  const crowd = `${narrative.bulls} bull · ${narrative.bears} bear`;
  if (narrative.net >= 0.15 && phaseScore <= -1) {
    return {
      kind: 'crowd_bull_tape_bear',
      text: `Analysts lean bullish (${crowd}) but price is ${phaseLabel.toLowerCase()}. The crowd is either early or wrong.`,
    };
  }
  if (narrative.net <= -0.15 && phaseScore >= 2) {
    return {
      kind: 'crowd_bear_tape_bull',
      text: `Analysts lean bearish (${crowd}) but price is ${phaseLabel.toLowerCase()}. The crowd is either early or wrong.`,
    };
  }
  return null;
}
