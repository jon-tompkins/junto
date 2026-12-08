import { escapeLike } from '@/lib/like';
import { isAllowedTicker } from '@/lib/mcp/guard';

/**
 * Listed stocks vs companies that still have no ticker.
 *
 * Anthropic (ANT), SpaceX (SPCX), and Cerebras (CBRS) are listed. A call on
 * those symbols is a normal priced position when it starts on or after the
 * listing date, and unpriced (and unscored) when it starts before. OpenAI,
 * xAI, Stripe, Databricks, and the other still-private names never get a
 * price. Aliases are not consulted: a real ticker such as TSLA stays priced
 * even if an alias string mentions a private company.
 *
 * Stored rows are not rewritten. Read paths hide the price and skip scoring
 * for calls that are unpriced under this rule. A later close of one of those
 * calls is logged unscored, with no return.
 *
 * ANTHROPIC and $ANTHROPIC are spellings of ANT. canonicalTicker folds them
 * (and the mixed-case company name) onto ANT at read time. Calls dated before
 * the ANT listing stay unpriced.
 */

/** Inserted into the analyst-profile prompt. */
export const PRIVATE_COMPANY_EXTRACTION_RULE = `LISTED COMPANIES USE THEIR TICKER. PRIVATE COMPANIES USE THEIR NAME:
- Anthropic, SpaceX, and Cerebras are listed. Use the tickers ANT, SPCX, and CBRS. Do not key those companies by name.
- OpenAI, xAI, Stripe, Databricks, Anduril, Perplexity, Mistral, Scale AI, and Figure AI are private. They have no listed ticker. Do not invent one (OAI, XAI, OPENAI, STRIPE, DBRX, or anything similar). Key them by the company name ("OpenAI", "Stripe") with asset_class "sector". They are themes and must not carry a price.
- A cashtag in this account's own words is a ticker when it is a real listed stock, ETF, or traded crypto asset, including ANT, SPCX, CBRS, and listed funds such as ANTZ.`;

/** First session the symbol could actually be traded. A call dated before this is not a position in the stock. */
export const LISTING_DATES: Record<string, string> = {
  ANT: '2026-11-19',
  SPCX: '2026-06-12',
  CBRS: '2026-05-14',
};

/** Symbols that are not, and have never been, a listing. */
const ALWAYS_PRIVATE_TICKERS: Record<string, string> = {
  OAI: 'OpenAI',
  OPENAI: 'OpenAI',
  XAI: 'xAI',
  STRIPE: 'Stripe',
  DBRX: 'Databricks',
  SPACEX: 'SpaceX',
};

/**
 * Listed funds that mention a company in the name. They are the fund, not a
 * stand-in for a private company, so they always price.
 */
const LISTED_EXPOSURE = new Set(['ANUU', 'ANDD', 'ANTT', 'ANTZ']);

const PRIVATE_DISPLAY: Record<string, string> = {
  openai: 'OpenAI',
  'open ai': 'OpenAI',
  xai: 'xAI',
  'x ai': 'xAI',
  stripe: 'Stripe',
  databricks: 'Databricks',
  anduril: 'Anduril',
  perplexity: 'Perplexity',
  mistral: 'Mistral',
  'mistral ai': 'Mistral',
  'scale ai': 'Scale AI',
  'figure ai': 'Figure AI',
};

const NAME_PREFIXES = ['openai', 'databricks', 'anduril', 'perplexity', 'stripe'];

export function normInstrumentName(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
}

/**
 * Read-time spellings of a listed symbol. Stored rows are not rewritten.
 * ANTHROPIC, $ANTHROPIC, and the company-name casing Anthropic are ANT.
 * A call on any of those is priced only from the ANT listing date.
 */
const TICKER_ALIASES: Record<string, string> = {
  ANTHROPIC: 'ANT',
};

/** Strip a leading cashtag, uppercase, and fold a known alias. `$ANT` and `ant` are both `ANT`. */
export function canonicalTicker(ticker: string): string {
  const upper = ticker.trim().replace(/^\$+/, '').toUpperCase();
  return TICKER_ALIASES[upper] ?? upper;
}

/** True when this spelling is an alias, not the listed symbol itself. */
export function isTickerAlias(ticker: string): boolean {
  const upper = ticker.trim().replace(/^\$+/, '').toUpperCase();
  return Object.prototype.hasOwnProperty.call(TICKER_ALIASES, upper);
}

/**
 * Stored spellings that should be read together with this symbol.
 * Cashtag forms are included.
 */
export function tickerSpellings(ticker: string): string[] {
  const canon = canonicalTicker(ticker);
  if (!canon) return [];
  const aliases = Object.keys(TICKER_ALIASES).filter((key) => TICKER_ALIASES[key] === canon);
  const out = new Set<string>([canon, `$${canon}`]);
  for (const alias of aliases) {
    out.add(alias);
    out.add(`$${alias}`);
    // Rows stored as the company name ("Anthropic") rather than the cashtag.
    const titled = alias.charAt(0) + alias.slice(1).toLowerCase();
    if (titled !== alias) out.add(titled);
  }
  return [...out];
}

/**
 * Case-insensitive match patterns for one request.
 * The caller's spelling is kept (themes are not uppercased). Alias families
 * (ANT / ANTHROPIC) are included. Null when the text is not an allowed ticker.
 */
export function tickerMatchPatterns(requested: string): string[] | null {
  const stripped = String(requested ?? '').trim().replace(/^\$+/, '');
  if (!isAllowedTicker(stripped)) return null;
  const patterns = new Set<string>([stripped]);
  const upper = stripped.toUpperCase();
  const canon = canonicalTicker(stripped);
  if (isTickerAlias(stripped) || TICKER_ALIASES[upper] || Object.values(TICKER_ALIASES).includes(canon)) {
    for (const spelling of tickerSpellings(canon)) patterns.add(spelling);
  }
  return [...patterns];
}

/** PostgREST filter: case-insensitive exact match. Values are grammar-checked and LIKE-escaped. */
export function tickerIlikeFilter(requested: string, column = 'ticker'): string | null {
  const patterns = tickerMatchPatterns(requested);
  if (!patterns) return null;
  return patterns.map((pattern) => `${column}.ilike."${escapeLike(pattern)}"`).join(',');
}

function strippedKey(ticker: string): string {
  return ticker.trim().replace(/^\$+/, '');
}

/** All-caps symbol, including exchange suffixes. `$ANT` counts. `OpenAI` does not. */
export function isTickerShaped(ticker: string): boolean {
  return /^[A-Z][A-Z0-9.]{0,9}$/.test(strippedKey(ticker));
}

/** Company display name when the key itself is that private company, else null. */
export function privateCompanyName(raw: string | null | undefined): string | null {
  if (!raw || isTickerShaped(raw)) return null;
  const n = normInstrumentName(raw);
  if (!n) return null;
  if (PRIVATE_DISPLAY[n]) return PRIVATE_DISPLAY[n];
  for (const prefix of NAME_PREFIXES) {
    if (n.startsWith(prefix + ' ')) return PRIVATE_DISPLAY[prefix];
  }
  return null;
}

export function isPseudoPrivateTicker(ticker: string): boolean {
  return Object.prototype.hasOwnProperty.call(ALWAYS_PRIVATE_TICKERS, canonicalTicker(ticker));
}

/** The key is a still-private company, ignoring aliases and ignoring listing-date names. */
export function isAlwaysPrivateKey(ticker: string): boolean {
  const t = canonicalTicker(ticker);
  if (!t || LISTED_EXPOSURE.has(t)) return false;
  if (isPseudoPrivateTicker(t)) return true;
  return privateCompanyName(strippedKey(ticker)) != null;
}

/** Display name for a still-private company, including pseudo-tickers (`OAI` → OpenAI). */
export function privateCompanySubject(ticker: string): string | null {
  const t = canonicalTicker(ticker);
  if (Object.prototype.hasOwnProperty.call(ALWAYS_PRIVATE_TICKERS, t)) return ALWAYS_PRIVATE_TICKERS[t];
  return privateCompanyName(strippedKey(ticker));
}

/** @deprecated name kept for isPriceable: always-private keys are not instruments. Listed names are. */
export function isNonInstrument(ticker: string): boolean {
  return isAlwaysPrivateKey(ticker);
}

function callDay(when: string | null | undefined): string | null {
  if (!when) return null;
  const day = when.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
}

/**
 * True when this call must not be priced or scored.
 * A listing-date symbol is unpriced only when the call's entry/since day is
 * before the IPO. No date means it does not predate the listing.
 */
export function isUnpricedCall(ticker: string, when?: string | null): boolean {
  const t = canonicalTicker(ticker);
  if (!t || LISTED_EXPOSURE.has(t)) return false;
  if (isAlwaysPrivateKey(ticker)) return true;
  const listed = LISTING_DATES[t];
  const day = callDay(when);
  return listed != null && day != null && day < listed;
}

/** Closed calls and open marks count toward hit rate and smart money. */
export function isScoredInstrument(ticker: string, when?: string | null): boolean {
  return !isUnpricedCall(ticker, when);
}

export interface GuardedExtraction {
  ticker: string;
  asset_class: 'equity' | 'crypto' | 'sector';
  /** False → never attach an entry price. Listing-date names stay true; the call date decides. */
  priceable: boolean;
  company: string | null;
}

export function guardExtractedPosition(
  ticker: string,
  assetClass: 'equity' | 'crypto' | 'sector' | null | undefined,
  _aliases?: string[] | null,
): GuardedExtraction {
  if (isAlwaysPrivateKey(ticker)) {
    const company = ALWAYS_PRIVATE_TICKERS[canonicalTicker(ticker)] || privateCompanyName(strippedKey(ticker));
    return { ticker, asset_class: 'sector', priceable: false, company };
  }
  const cls = assetClass === 'equity' || assetClass === 'crypto' || assetClass === 'sector' ? assetClass : 'equity';
  return { ticker, asset_class: cls, priceable: true, company: null };
}

export interface HitRateFold {
  total: number;
  scored: number;
  wins: number;
  losses: number;
  avg_return_pct: number | null;
}

/** Hit-rate fold. Pre-listing and still-private rows are omitted, so they cannot move the rate. */
export function summarizeHitRate(
  rows: Array<{ ticker: string; outcome: string | null; return_pct: number | null; entry_date?: string | null }>,
): HitRateFold {
  let total = 0;
  let wins = 0;
  let losses = 0;
  let retSum = 0;
  let retCount = 0;
  for (const r of rows) {
    if (!isScoredInstrument(r.ticker, r.entry_date)) continue;
    total += 1;
    if (r.outcome === 'win') wins += 1;
    else if (r.outcome === 'loss') losses += 1;
    if (r.return_pct != null) {
      retSum += Number(r.return_pct);
      retCount += 1;
    }
  }
  return {
    total,
    scored: wins + losses,
    wins,
    losses,
    avg_return_pct: retCount > 0 ? retSum / retCount : null,
  };
}

function callWhen(pos: object): string | null {
  const p = pos as { since?: string | null; entry_date?: string | null; entry_at?: string | null };
  return p.since || p.entry_date || p.entry_at || null;
}

/** Read-time view of an open position. An unpriced call stays visible, without a price. */
export function presentOpenPosition<T extends object>(ticker: string, pos: T): T {
  if (!isUnpricedCall(ticker, callWhen(pos))) return pos;
  const next = { ...pos } as T & {
    asset_class?: string;
    entry_price?: number;
    entry_at?: string;
    entry_tweet_id?: string;
  };
  if (isAlwaysPrivateKey(ticker)) next.asset_class = 'sector';
  delete next.entry_price;
  delete next.entry_at;
  delete next.entry_tweet_id;
  return next;
}

/**
 * Read-time view of a closed call. Dropping the price also drops the score,
 * so an unpriced row is never shown as a win or a loss.
 */
export function presentClosedCall<T extends {
  ticker: string;
  entry_date?: string | null;
  outcome?: string | null;
  return_pct?: number | null;
  entry_price?: number | null;
  exit_price?: number | null;
  alpha_pct?: number | null;
  benchmark_return_pct?: number | null;
}>(row: T): T {
  if (isScoredInstrument(row.ticker, row.entry_date)) return row;
  return {
    ...row,
    outcome: 'unscored',
    return_pct: null,
    entry_price: null,
    exit_price: null,
    alpha_pct: null,
    benchmark_return_pct: null,
  };
}
