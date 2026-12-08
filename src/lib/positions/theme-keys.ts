import { canonicalTicker, isTickerAlias, isTickerShaped } from '../instruments';
import { classifyTicker } from '../prices';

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
  /** Finer than last_mentioned when a caller has it. Not on source_positions today. */
  updated_at?: string | null;
  created_at?: string | null;
  /** Opening-call instant, when known. */
  entry_at?: string | null;
  entry_price?: number | null;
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
 * Listed symbols go through canonicalTicker (`$SPCX` and `spcx` are `SPCX`).
 * Other keys only drop a leading cashtag. canonicalTicker uppercases, and
 * `ß` becomes `SS`, so its length cannot be used to slice the original.
 */
function withoutCashtag(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || isPreservedKey(trimmed)) return trimmed;
  // ANTHROPIC / $ANTHROPIC / Anthropic fold onto ANT. A mixed-case name that
  // is not an alias ("Samsung") keeps its spelling.
  if (isTickerAlias(trimmed) || isTickerShaped(trimmed)) return canonicalTicker(trimmed);
  return trimmed.replace(/^\$+/, '');
}

function isSymbolSpelling(ticker: string): boolean {
  if (isPreservedKey(ticker)) return false;
  if (isTickerAlias(ticker)) return true;
  const body = ticker.trim().replace(/^\$+/, '');
  if (!body || isTickerShaped(body)) return !!body && isTickerShaped(body);
  // "btc" is a symbol. "Samsung", "biotech", and "Straße" are names.
  if (/[a-z]/.test(body) && body.length > 5) return false;
  return isTickerShaped(canonicalTicker(body));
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
export function normalizeThemeKey(raw: string, assetClass?: string | null): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return '';
  if (isPreservedKey(trimmed)) return trimmed;
  const body = withoutCashtag(trimmed);
  if (isPreservedKey(body)) return trimmed;
  let s = body.toLocaleLowerCase('en');
  s = s.replace(/\(s\)/g, 's');
  s = s.replace(/[_/|+&]+/g, ' ');
  s = s.replace(/-/g, ' ');
  // Keep Unicode letters (Straße, 币安人生). Drop punctuation only.
  s = s.replace(/[^\p{L}\p{N}\s]/gu, '');
  s = s.replace(/\s+/g, ' ').trim();
  // Trailing-s fold is for words. All-caps 2–6 symbols, equity/crypto rows,
  // and known tickers stay intact: PANWS is not PANW.
  if (s && !blocksPluralStem(body, assetClass)) {
    s = s
      .split(' ')
      .map((word) => WORD_SYNONYMS[stemWord(word)] ?? stemWord(word))
      .join(' ');
    s = PHRASE_SYNONYMS[s] ?? s;
  }
  if (!s) return body.toLocaleLowerCase('en');
  return s;
}

function blocksPluralStem(body: string, assetClass?: string | null): boolean {
  if (assetClass === 'equity' || assetClass === 'crypto') return true;
  if (/^[A-Z]{2,6}$/.test(body)) return true;
  if (!isTickerShaped(body)) return false;
  const kind = classifyTicker(canonicalTicker(body));
  return kind === 'crypto' || kind === 'equity';
}

function mentionTime(pos: ThemeFields | null | undefined): number {
  const raw = pos?.last_mentioned || pos?.since || '';
  const t = Date.parse(raw);
  return Number.isNaN(t) ? 0 : t;
}

function instant(value?: string | null): number {
  if (!value) return Number.NEGATIVE_INFINITY;
  const t = Date.parse(value);
  return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t;
}

// Same-instant opposite stances do not depend on key spelling.
// bullish, then bearish, then cautious, then neutral.
const STANCE_RANK: Record<string, number> = { bullish: 0, bearish: 1, cautious: 2, neutral: 3 };

/**
 * Which duplicate row wins. Key spelling is not a tie-break.
 * 1. Later last_mentioned.
 * 2. A finer clock when the row has one — updated_at, then created_at, then
 *    entry_at (the opening tweet). source_positions does not store these;
 *    when both rows lack them this step is a tie and the rule below applies.
 * 3. Later since.
 * 4. Fixed stance order above.
 */
function prefers(aKey: string, a: ThemeFields, bKey: string, b: ThemeFields): boolean {
  void aKey;
  void bKey;
  const la = instant(a.last_mentioned);
  const lb = instant(b.last_mentioned);
  if (la !== lb) return la > lb;
  for (const field of ['updated_at', 'created_at', 'entry_at'] as const) {
    if (!a[field] && !b[field]) continue;
    const da = instant(a[field]);
    const db = instant(b[field]);
    if (da !== db) return da > db;
  }
  const sa = instant(a.since);
  const sb = instant(b.since);
  if (sa !== sb) return sa > sb;
  const ra = STANCE_RANK[a.stance ?? ''] ?? 4;
  const rb = STANCE_RANK[b.stance ?? ''] ?? 4;
  return ra < rb;
}

/** #173 tie-break. True when `a` wins over `b`. Spelling is not an input. */
export function prefersThemeRow(a: ThemeFields, b: ThemeFields): boolean {
  return prefers('', a, '', b);
}

/**
 * Identity used only to decide "same theme". Preserved keys never share a
 * group with a rewritten form. $SPCX and SPCX share one. gold and GOLD share
 * one. AAPL and MSFT do not.
 */
export function comparisonKey(ticker: string, assetClass?: string | null): string {
  const trimmed = (ticker ?? '').trim();
  if (!trimmed) return '';
  if (isPreservedKey(trimmed)) return `\0id:${trimmed}`;
  const body = withoutCashtag(trimmed);
  if (isPreservedKey(body)) return `\0id:${body}`;
  return `n:${normalizeThemeKey(body, assetClass)}`;
}

/** Original spelling to show or store. Most-used wins; ties break alphabetically. */
export function chooseCanonicalSpelling(items: { spelling: string; count: number }[]): string {
  const sorted = [...items].filter((item) => item.spelling).sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    return a.spelling.localeCompare(b.spelling);
  });
  return sorted[0]?.spelling ?? '';
}

type SpellingChoice = {
  spelling: string;
  count: number;
  asset_class?: string | null;
  entry_price?: number | null;
};

function groupIsInstrument(items: SpellingChoice[]): boolean {
  return items.some((item) =>
    item.asset_class === 'equity'
    || item.asset_class === 'crypto'
    || (typeof item.entry_price === 'number' && Number.isFinite(item.entry_price)),
  );
}

/**
 * All-caps label only when this group is an instrument (equity/crypto, or a
 * priced row) AND that all-caps spelling is one of the stored keys.
 * Never invent GOLD from a theme stored as gold, and never drop a leading $.
 */
function symbolLabel(items: SpellingChoice[]): string | null {
  if (!groupIsInstrument(items)) return null;
  const caps = items.filter((item) => {
    const spelling = item.spelling.trim();
    return spelling === canonicalTicker(spelling) && isTickerShaped(spelling);
  });
  if (!caps.length) return null;
  return chooseCanonicalSpelling(caps);
}

/** Stored spelling for a group. `fallback` is used when nothing else qualifies. */
export function displayTicker(items: SpellingChoice[], fallback?: string): string {
  return symbolLabel(items) || fallback || chooseCanonicalSpelling(items);
}

/**
 * Closed-call total for one heatmap group. Counts are already folded by
 * lowercased outcome ticker, so each lowercased spelling is added once.
 * META and meta must not both add the META total.
 */
export function closedCountForSpellings(
  spellings: Iterable<string>,
  closedByLower: ReadonlyMap<string, number>,
): number {
  const seen = new Set<string>();
  let total = 0;
  for (const spelling of spellings) {
    const key = spelling.toLocaleLowerCase('en');
    if (seen.has(key)) continue;
    seen.add(key);
    total += closedByLower.get(key) ?? 0;
  }
  return total;
}

/**
 * Ticker passed to source_call_outcomes. The raw spelling, never the
 * comparison key — outcome rows are stored under the original ticker.
 */
export function outcomeQueryTicker(requested: string): string {
  return (requested ?? '').trim();
}

function storedSpelling(raw: string): string {
  // Keep a leading cashtag. `$ANT` is a stored spelling; comparison still
  // matches it to ANT via canonicalTicker.
  return raw.trim();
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
  const cmp = comparisonKey(trimmed, _assetClass);
  let winner: string | null = null;
  for (const [key, pos] of Object.entries(existing || {})) {
    if (!pos || Array.isArray(pos) || comparisonKey(key, pos.asset_class) !== cmp) continue;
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
    if (!pos || Array.isArray(pos) || typeof raw !== 'string') continue;
    const cmp = comparisonKey(raw, pos.asset_class);
    const list = groups.get(cmp) ?? [];
    list.push({ raw, pos });
    groups.set(cmp, list);
  }

  const out = new Map<string, T>();
  for (const [cmp, list] of groups) {
    const stored = Object.entries(existing || {}).filter((entry): entry is [string, ThemeFields] => {
      const [key, pos] = entry;
      return !!pos && !Array.isArray(pos) && comparisonKey(key, pos.asset_class) === cmp;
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
    if (pos && !Array.isArray(pos) && isThemeKey(key, pos.asset_class)) keys.push(key);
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
    // Arrays are the unscored supports bucket, not a theme row. "supports"
    // and a theme named "support" share a comparison key, so the array must
    // not enter the group or it can replace that theme.
    if (!pos || typeof pos !== 'object' || Array.isArray(pos)) continue;
    const cmp = comparisonKey(key, pos.asset_class);
    const list = groups.get(cmp) ?? [];
    list.push({ key, pos });
    groups.set(cmp, list);
  }

  const out: Record<string, T> = {};
  for (const list of groups.values()) {
    const winner = list.reduce((best, cur) => (prefers(cur.key, cur.pos, best.key, best.pos) ? cur : best));
    const counts = new Map<string, number>();
    for (const item of list) counts.set(item.key, (counts.get(item.key) ?? 0) + 1);
    const label = displayTicker(list.map((item) => ({
      spelling: item.key,
      count: counts.get(item.key) ?? 1,
      asset_class: item.pos.asset_class,
      entry_price: item.pos.entry_price,
    })), winner.key);
    out[label] = winner.pos;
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
  const kept = new Map<string, { row: T; spellings: Map<string, SpellingChoice> }>();
  const order: string[] = [];

  for (const row of rows) {
    if (!row || typeof row.ticker !== 'string') continue;
    const bucket = `${row.source_id ?? ''}\0${comparisonKey(row.ticker, row.asset_class)}`;
    const prev = kept.get(bucket);
    const choice: SpellingChoice = {
      spelling: row.ticker,
      count: 1,
      asset_class: row.asset_class,
      entry_price: row.entry_price,
    };
    if (!prev) {
      kept.set(bucket, { row, spellings: new Map([[row.ticker, choice]]) });
      order.push(bucket);
      continue;
    }
    const prior = prev.spellings.get(row.ticker);
    prev.spellings.set(row.ticker, {
      spelling: row.ticker,
      count: (prior?.count ?? 0) + 1,
      asset_class: row.asset_class ?? prior?.asset_class,
      entry_price: typeof row.entry_price === 'number' ? row.entry_price : prior?.entry_price,
    });
    if (prefers(row.ticker, row, prev.row.ticker, prev.row)) prev.row = row;
  }

  return order
    .map((key) => {
      const entry = kept.get(key)!;
      const label = displayTicker([...entry.spellings.values()], entry.row.ticker);
      const row = label && label !== entry.row.ticker ? { ...entry.row, ticker: label } : entry.row;
      return row;
    })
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
    const spelling = displayTicker(list.map((row) => ({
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
    const spelling = displayTicker(list.map((row) => ({ spelling: String(row.ticker ?? ''), count: 1 })));
    out.push(list.find((row) => row.ticker === spelling) ?? list[0]);
  }
  return out;
}
