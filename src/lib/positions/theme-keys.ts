import { canonicalTicker, isTickerShaped } from '../instruments';

// Theme position keys are free text ("data centers", "data_centers", "Samsung").
// The same source can end up with several rows for one theme. These helpers
// normalize that text and:
//   - at extraction time, point a new spelling at the source's existing key so
//     the write updates that row instead of inserting another one
//   - at read time, collapse the rows already stored so a surface shows one
//     stance per theme (latest mention wins)
// They do not delete or merge database rows. A one-off cleanup is separate.

export interface ThemeFields {
  last_mentioned?: string | null;
  since?: string | null;
  asset_class?: string | null;
  stance?: string | null;
}

// Words that end in s but are not plurals, plus a few finance terms we should
// not stem into a different idea ("futures" → "future").
const NO_STEM = new Set([
  'alias', 'aliases', 'analysis', 'atlas', 'bias', 'chaos', 'crisis', 'earnings',
  'futures', 'gas', 'news', 'series', 'species', 'thesis', 'this',
]);

const WORD_SYNONYMS: Record<string, string> = {
  centre: 'center',
  defence: 'defense',
};

const PHRASE_SYNONYMS: Record<string, string> = {
  datacenter: 'data center',
  datacentre: 'data center',
  'data centre': 'data center',
};

// Class-share tickers (BRK-B, BRK.B) and chain ids are case-sensitive identities.
// They are never lowercased, stemmed, or stripped.
function isPunctuatedTicker(ticker: string): boolean {
  return /^[A-Za-z0-9]{1,6}[.\-][A-Za-z0-9]{1,4}$/.test(ticker);
}

function isChainAddress(ticker: string): boolean {
  if (ticker.includes(':')) return true;
  if (/^0x[a-fA-F0-9]{40}$/.test(ticker)) return true;
  // Solana and other base58 account ids. Short symbols never reach this length.
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(ticker);
}

export function isPreservedKey(ticker: string): boolean {
  const t = (ticker ?? '').trim();
  if (!t) return false;
  return isChainAddress(t) || isPunctuatedTicker(t);
}

/**
 * Listed symbols go through canonicalTicker ($SPCX and spcx are SPCX).
 * A cashtag on a phrase keeps the phrase's case; canonicalTicker's length
 * is how many leading $ were removed, so this does not reimplement that strip.
 */
function withoutCashtag(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || isPreservedKey(trimmed)) return trimmed;
  const symbol = canonicalTicker(trimmed);
  if (isTickerShaped(trimmed)) return symbol;
  return trimmed.slice(trimmed.length - symbol.length);
}

function isSymbolSpelling(ticker: string): boolean {
  if (isPreservedKey(ticker)) return false;
  if (isTickerShaped(ticker)) return true;
  const canon = canonicalTicker(ticker);
  if (!isTickerShaped(canon)) return false;
  // "btc" is a symbol. "Samsung" and "biotech" are names.
  const body = ticker.trim().slice(ticker.trim().length - canon.length);
  return !/[a-z]/.test(body) || body.length <= 5;
}

/**
 * True when this key is a theme/sector phrase rather than a listed symbol.
 * Compact symbols (BTC, SMH, DRO.AX) stay symbols, including sector-labeled ETFs.
 * Long or punctuated names (Samsung, data centers, uranium) are themes.
 */
export function isThemeKey(ticker: string, assetClass?: string | null): boolean {
  const t = (ticker ?? '').trim();
  if (!t || isPreservedKey(t) || isSymbolSpelling(t)) return false;
  if (assetClass === 'sector' || assetClass === 'theme') return true;
  return true;
}

function stemWord(word: string): string {
  if (word.length < 5 || NO_STEM.has(word)) return word;
  if (word.endsWith('ies') && word.length > 5) return `${word.slice(0, -3)}y`;
  if (/(ches|shes|sses|xes|zes)$/.test(word) && word.length > 5) return word.slice(0, -2);
  if (
    word.endsWith('s')
    && !word.endsWith('ss')
    && !word.endsWith('us')
    && !word.endsWith('is')
    && !word.endsWith('os')
  ) {
    return word.slice(0, -1);
  }
  return word;
}

/**
 * Comparison key only. Callers must not display or store this string.
 * Preserved identities (chain addresses, BRK-B) come back unchanged.
 */
export function normalizeThemeKey(raw: string): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return '';
  if (isPreservedKey(trimmed)) return trimmed;
  const body = withoutCashtag(trimmed);
  if (isPreservedKey(body)) return trimmed;
  let s = body.toLowerCase();
  s = s.replace(/\(s\)/g, 's');
  s = s.replace(/[_/|+&]+/g, ' ');
  s = s.replace(/-/g, ' ');
  s = s.replace(/[^a-z0-9\s]/g, '');
  s = s.replace(/\s+/g, ' ').trim();
  if (!s) return '';
  s = s
    .split(' ')
    .map((word) => WORD_SYNONYMS[stemWord(word)] ?? stemWord(word))
    .join(' ');
  return PHRASE_SYNONYMS[s] ?? s;
}

function mentionTime(pos: ThemeFields | null | undefined): number {
  const raw = pos?.last_mentioned || pos?.since || '';
  const t = Date.parse(raw);
  return Number.isNaN(t) ? 0 : t;
}

/** True when row A should win over row B (later mention, then stable original key). */
function prefers(aKey: string, a: ThemeFields, bKey: string, b: ThemeFields): boolean {
  const ta = mentionTime(a);
  const tb = mentionTime(b);
  if (ta !== tb) return ta > tb;
  return aKey.localeCompare(bKey) < 0;
}

/**
 * Identity used only to decide "same theme". Preserved keys never share a
 * group with a rewritten form. $SPCX and SPCX share one. gold and GOLD share
 * one. AAPL and MSFT do not.
 */
export function comparisonKey(ticker: string): string {
  const trimmed = (ticker ?? '').trim();
  if (!trimmed) return '';
  if (isPreservedKey(trimmed)) return `\0id:${trimmed}`;
  const body = withoutCashtag(trimmed);
  if (isPreservedKey(body)) return `\0id:${body}`;
  return `n:${normalizeThemeKey(body)}`;
}

/** Original spelling to show or store. Most-used wins; ties break alphabetically. */
export function chooseCanonicalSpelling(items: { spelling: string; count: number }[]): string {
  const sorted = [...items].filter((item) => item.spelling).sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    return a.spelling.localeCompare(b.spelling);
  });
  return sorted[0]?.spelling ?? '';
}

/**
 * Ticker passed to source_call_outcomes. The raw spelling, never the
 * comparison key — outcome rows are stored under the original ticker.
 */
export function outcomeQueryTicker(requested: string): string {
  return (requested ?? '').trim();
}

function storedSpelling(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || isPreservedKey(trimmed)) return trimmed;
  return withoutCashtag(trimmed);
}

/**
 * Key to write for one model-emitted theme. Matches an existing stored
 * spelling when this source already has the theme. Otherwise keeps the
 * emitted spelling ($ stripped). Never returns the comparison key.
 */
export function resolveThemeStorageKey(
  emitted: string,
  existing: Record<string, ThemeFields | undefined> | null | undefined,
  _assetClass?: string | null,
): string {
  if (typeof emitted !== 'string') return emitted;
  const trimmed = emitted.trim();
  if (!trimmed) return emitted;
  const cmp = comparisonKey(trimmed);
  let winner: string | null = null;
  for (const [key, pos] of Object.entries(existing || {})) {
    if (!pos || comparisonKey(key) !== cmp) continue;
    if (winner == null || prefers(key, pos, winner, existing?.[winner] || {})) winner = key;
  }
  return winner ?? storedSpelling(trimmed);
}

/**
 * Collapse one extraction response onto storage keys. Two spellings of the
 * same theme resolve the same way regardless of object order. An existing
 * stored key wins over a new spelling; the payload is the emission that
 * already uses that key, otherwise the alphabetically first spelling.
 */
export function resolveEmittedPositions<T extends ThemeFields>(
  emitted: Record<string, T> | null | undefined,
  existing: Record<string, ThemeFields | undefined> | null | undefined,
): Map<string, T> {
  const groups = new Map<string, { raw: string; pos: T }[]>();
  for (const [raw, pos] of Object.entries(emitted || {})) {
    if (!pos || typeof raw !== 'string') continue;
    const cmp = comparisonKey(raw);
    const list = groups.get(cmp) ?? [];
    list.push({ raw, pos });
    groups.set(cmp, list);
  }

  const out = new Map<string, T>();
  for (const [cmp, list] of groups) {
    const stored = Object.entries(existing || {}).filter((entry): entry is [string, ThemeFields] => {
      const [key, pos] = entry;
      return !!pos && comparisonKey(key) === cmp;
    });
    let storage: string;
    if (stored.length) {
      const exact = stored.find(([key]) => list.some((item) => storedSpelling(item.raw) === key || item.raw.trim() === key));
      if (exact) storage = exact[0];
      else storage = stored.reduce((best, cur) => (prefers(cur[0], cur[1], best[0], best[1]) ? cur : best))[0];
    } else {
      const spellings = list.map((item) => storedSpelling(item.raw)).sort((a, b) => a.localeCompare(b));
      storage = spellings[0];
    }
    const payload = [...list].sort((a, b) => {
      const aExact = storedSpelling(a.raw) === storage || a.raw.trim() === storage ? 0 : 1;
      const bExact = storedSpelling(b.raw) === storage || b.raw.trim() === storage ? 0 : 1;
      if (aExact !== bExact) return aExact - bExact;
      return storedSpelling(a.raw).localeCompare(storedSpelling(b.raw));
    })[0];
    out.set(storage, payload.pos);
  }
  return out;
}

/** Stored theme keys, for the extraction prompt. Exact spellings, sorted. */
export function themeKeysForPrompt(
  positions: Record<string, ThemeFields | undefined> | null | undefined,
): string[] {
  if (!positions) return [];
  const keys: string[] = [];
  for (const [key, pos] of Object.entries(positions)) {
    if (pos && isThemeKey(key, pos.asset_class)) keys.push(key);
  }
  keys.sort((a, b) => a.localeCompare(b));
  return keys;
}

/**
 * One entry per theme. The kept row is the latest mention (its stance and
 * the rest of that row). The map key is that row's original spelling, or the
 * most-used spelling when counts are provided via rows. The comparison key
 * is never written back.
 */
export function collapseThemePositions<T extends ThemeFields>(
  positions: Record<string, T> | null | undefined,
): Record<string, T> {
  if (!positions) return {};
  const groups = new Map<string, { key: string; pos: T }[]>();
  for (const [key, pos] of Object.entries(positions)) {
    if (!pos || typeof pos !== 'object') continue;
    const cmp = comparisonKey(key);
    const list = groups.get(cmp) ?? [];
    list.push({ key, pos });
    groups.set(cmp, list);
  }

  const out: Record<string, T> = {};
  for (const list of groups.values()) {
    const winner = list.reduce((best, cur) => (prefers(cur.key, cur.pos, best.key, best.pos) ? cur : best));
    out[winner.key] = winner.pos;
  }
  return out;
}

export type ThemePositionRow = ThemeFields & {
  ticker: string;
  source_id?: string | null;
};

/** Same collapse for per-row reads (one source, or many). Latest mention wins. */
export function collapseThemeRows<T extends ThemePositionRow>(rows: readonly T[] | null | undefined): T[] {
  if (!rows?.length) return [];
  const kept = new Map<string, T>();
  const order: string[] = [];

  for (const row of rows) {
    if (!row || typeof row.ticker !== 'string') continue;
    const bucket = `${row.source_id ?? ''}\0${comparisonKey(row.ticker)}`;
    const prev = kept.get(bucket);
    if (!prev) {
      kept.set(bucket, row);
      order.push(bucket);
      continue;
    }
    if (prefers(row.ticker, row, prev.ticker, prev)) kept.set(bucket, row);
  }

  return order
    .map((key) => kept.get(key)!)
    .sort((a, b) => mentionTime(b) - mentionTime(a) || a.ticker.localeCompare(b.ticker));
}

/**
 * The one position a ticker/theme page should show for this source.
 * The key is an original spelling. Latest mention supplies the stance.
 */
export function selectPosition<T extends ThemeFields>(
  positions: Record<string, T> | null | undefined,
  query: string,
): { key: string; position: T } | null {
  const q = (query ?? '').trim();
  if (!q || !positions) return null;
  const collapsed = collapseThemePositions(positions);
  const want = comparisonKey(q);
  for (const [key, position] of Object.entries(collapsed)) {
    if (comparisonKey(key) === want) return { key, position };
  }
  return null;
}

type PulseTickerRow = {
  ticker?: string;
  handle?: string;
  sources?: number;
  bullish?: number;
  bearish?: number;
  neutral?: number;
};

/** Merge pulse list rows that are spellings of one theme. Keeps an original ticker. */
export function dedupePulseSummary<T extends Record<string, unknown>>(data: T): T {
  const next: Record<string, unknown> = { ...data };
  for (const key of ['hot', 'consensus']) {
    if (Array.isArray(next[key])) next[key] = mergePulseAggregates(next[key] as PulseTickerRow[]);
  }
  for (const key of ['new_calls', 'best_open', 'worst_open', 'recent_closed']) {
    if (Array.isArray(next[key])) next[key] = dedupePulsePerSource(next[key] as PulseTickerRow[]);
  }
  return next as T;
}

function mergePulseAggregates<T extends PulseTickerRow>(rows: T[]): T[] {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const ticker = String(row.ticker ?? '');
    const cmp = comparisonKey(ticker);
    const list = groups.get(cmp) ?? [];
    list.push(row);
    groups.set(cmp, list);
  }
  const merged: T[] = [];
  for (const list of groups.values()) {
    const spelling = chooseCanonicalSpelling(list.map((row) => ({
      spelling: String(row.ticker ?? ''),
      count: Number(row.sources) || 1,
    })));
    const base = list.find((row) => row.ticker === spelling) ?? list[0];
    merged.push({
      ...base,
      ticker: spelling,
      sources: list.reduce((sum, row) => sum + (Number(row.sources) || 0), 0),
      bullish: list.reduce((sum, row) => sum + (Number(row.bullish) || 0), 0),
      bearish: list.reduce((sum, row) => sum + (Number(row.bearish) || 0), 0),
      neutral: list.reduce((sum, row) => sum + (Number(row.neutral) || 0), 0),
    });
  }
  merged.sort((a, b) => (Number(b.sources) || 0) - (Number(a.sources) || 0) || String(a.ticker).localeCompare(String(b.ticker)));
  return merged;
}

function dedupePulsePerSource<T extends PulseTickerRow>(rows: T[]): T[] {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const handle = String(row.handle ?? '');
    const cmp = `${handle}\0${comparisonKey(String(row.ticker ?? ''))}`;
    const list = groups.get(cmp) ?? [];
    list.push(row);
    groups.set(cmp, list);
  }
  const out: T[] = [];
  for (const list of groups.values()) {
    const spelling = chooseCanonicalSpelling(list.map((row) => ({ spelling: String(row.ticker ?? ''), count: 1 })));
    out.push(list.find((row) => row.ticker === spelling) ?? list[0]);
  }
  return out;
}
