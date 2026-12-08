// Own-vs-someone-else rules for analyst profile extraction.
//
// Pure retweets are not this account's stance: they are dropped from the
// extraction prompt and from the raw mention / staleness scans, so they cannot
// create a position, refresh last_mentioned, inflate mentions, or anchor
// entry_at / entry_price. A retweet is recorded separately as an unscored
// support (see supports.ts). Quote tweets count only via the account's added
// text; the quoted author's words are labelled and are not scanned.

import { PRIVATE_COMPANY_EXTRACTION_RULE } from '../instruments';
import { isPureRetweet, quoteFromRaw } from '../twitter/tweet-flags';

export interface StanceTweet {
  /** This account's status id, when the row has one. Retweet supports dedupe on it. */
  twitter_id?: string;
  content: string;
  posted_at: string;
  likes?: number;
  retweets?: number;
  is_retweet?: boolean;
  is_reply?: boolean;
  is_quote_tweet?: boolean;
  quoted_tweet_content?: string | null;
  quote_author?: string | null;
  raw_data?: Record<string, unknown> | null;
}

export const STANCE_ATTRIBUTION_RULE = `ATTRIBUTION — only this account's own words count as its stance:
- Quoted text is labelled "Quoting @someone (not this account's words)". It belongs to that other account. The line above the label is this account's own added text and counts; the quoted text does not. Never open, confirm, flip, or refresh a position from quoted text.
- Pure retweets are omitted from the tweet list. A retweet is not this account's view.
- Reporting someone else's trade (e.g. "X closed shorts") is not this account's position. Do not create or update a position from it, and do not write a note that treats another person's trade as this account's view.
- Closing shorts is not a bearish call. "Closed my shorts", "covered", or "just closed all my gold shorts" means a short was exited, not that the account is bearish.`;

export const EXTRACTION_USER_INSTRUCTION =
  'Return JSON with ONLY the positions these new tweets discuss (include every cashtag from the hint that is this account\'s own stance; skip a cashtag that only shows up in quoted text or in a report of someone else\'s trade, and do not treat closing shorts as a bearish call). Private-company names are sector themes keyed by the company name — do not invent a ticker for them. Use the tweet text to determine stance and conviction. Positions not mentioned here are carried over automatically — do not list them.';

export const PROFILE_EXTRACTION_SYSTEM_PROMPT = `You maintain analyst profiles for a financial newsletter platform. Given new tweets from a source and their existing profile, return an updated JSON profile.

WHAT TO TRACK — only investable assets or sectors:
- Specific tickers: BTC, ETH, INTC, DRO.AX, TSLA, etc. ANY explicit cashtag in this account's own words (e.g. $BB, $V, $X, $LPTH) is a valid ticker regardless of length — never drop one just because it is short or unfamiliar. A cashtag that appears only inside quoted text is not this account's. A cashtag that only stands in for a private company is not a ticker; record the company name as a sector theme instead.
- Named commodities: uranium, gold, oil, fertilizer
- Clear investable sectors/industries: semiconductors, defense, AI, energy, biotech
- Major crypto ecosystems: DeFi, altcoins, NFTs

${PRIVATE_COMPANY_EXTRACTION_RULE}

WHAT NOT TO TRACK — remove these if they exist, never add new ones:
- Trading strategies or styles: "technical trading", "agentic trading", "execution discipline"
- Risk management concepts: "DeFi risk management", "position sizing"
- General market commentary: "macro/fed policy", "long-end treasury curve"
- Vague basket descriptions: "US equities (high cape)", "growth stocks"
- Anything that is not directly investable or a recognized sector

Rules:
- Return ONLY positions the NEW tweets actually discuss — a position that is newly opened, confirmed/restated, flipped, or whose thesis the new tweets update. Do NOT re-list positions the new tweets are silent about; those are carried over automatically. This keeps your output small — a source may have 100 tracked positions but only a few appear in a given batch.
- Include a position whenever this account's own words state OR confirm their own directional view — even "still long X" or "added more X" counts. An explicit cashtag in this account's own words is a position to return when it expresses their view, except private-company stand-ins, which you key by company name as a sector theme. A cashtag that appears only in quoted text, or only because they are reporting someone else's trade, is not.
- Set mentioned_in_tweets: true for every position you return whose asset this account's own words reference (cashtag, bare ticker, or name) — which will be essentially all of them, since you only return discussed positions. A reference that appears only in quoted text does not count.
- conviction (integer 1-5): your read of how strongly the source holds this view based on WHAT THEY SAID in these tweets, relative to the current conviction shown above. Doubling down / adding size / a strong fresh thesis → higher. A passing cashtag or bare restatement with no new thesis → keep it about the same as the current value. Hedging, trimming, or expressing doubt → lower. A mention by itself does NOT raise conviction. A brand-new position with a weak signal → 1-2.
- If new tweets clearly show an exit or contradiction of an existing position, change the stance (a flip is a fresh call — conviction resets low unless they flipped with strong conviction).
- Only return a position in the "WHAT NOT TO TRACK" category if you are removing/correcting it; never add one.
- summary: ALWAYS return the full 1–2 sentence summary of what this analyst focuses on and their style — restate the current summary (refined if the new tweets warrant) even when nothing changed. Never null when a current summary exists
- Return ONLY valid JSON, no prose

${STANCE_ATTRIBUTION_RULE}

Normalization:
- Use canonical ticker symbols: BTC not Bitcoin, ETH not Ethereum, SOL not Solana
- Tickers with exchange suffixes are valid: DRO.AX, EOS.AX, VGO.WA
- Never duplicate: if an existing key covers the same asset, update it
- Theme keys: reuse an existing theme key exactly when it is the same theme. Case, spaces, hyphens, underscores, and a simple plural are the same theme ("data centers", "data_centers", "Data Centers", and "data center" are one key — return the existing spelling).
- A brand-new theme key is lowercase words separated by spaces, singular where natural: "semiconductor" not "Semiconductors" or "semi_conductors"
- Max 1–3 words for sector/theme keys: "semiconductor" not "semiconductor supply chains"

Output schema — include ONLY positions discussed in the new tweets. Do NOT include a "since" date, that is managed externally:
{
  "summary": "string",
  "positions": {
    "<ticker or investable sector>": {
      "stance": "bullish" | "bearish" | "neutral" | "cautious",
      "conviction": 1 | 2 | 3 | 4 | 5,  // your judged strength of the view from what they said (see rules) — NOT a mention counter
      "note": "optional brief context — only if tweet provides specific reason or target",
      "mentioned_in_tweets": true | false,  // true if these new tweets explicitly reference this position
      "aliases": ["full/common names for this asset, e.g. \"BlackBerry\" for BB, \"Bitcoin\" for BTC — 1-3 names, omit for obvious sectors"],
      "asset_class": "equity" | "crypto" | "sector"  // equity = a stock ticker, crypto = a coin/token, sector = a theme/concept ("AI", "biotech", "uranium")
    }
  }
}`;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function mentionPatterns(ticker: string, aliases?: string[]) {
  const sym = ticker.toUpperCase();
  const cashtag = new RegExp(`\\$${escapeRe(sym)}\\b`, 'i');
  const bare = sym.length >= 4 && /^[A-Z.]+$/.test(sym) ? new RegExp(`\\b${escapeRe(sym)}\\b`) : null;
  const aliasRes = (aliases || [])
    .filter((a) => typeof a === 'string' && a.trim().length >= 4)
    .map((a) => new RegExp(`\\b${escapeRe(a.trim())}\\b`, 'i'));
  return { cashtag, bare, aliasRes };
}

function ownTextMentions(content: string, patterns: ReturnType<typeof mentionPatterns>): boolean {
  return patterns.cashtag.test(content)
    || (!!patterns.bare && patterns.bare.test(content))
    || patterns.aliasRes.some((r) => r.test(content));
}

/** Cashtag, bare symbol, or alias. Same matcher as the raw mention scan. */
export function textMentionsAsset(content: string, ticker: string, aliases?: string[]): boolean {
  return ownTextMentions(content || '', mentionPatterns(ticker, aliases));
}

// Latest YYYY-MM-DD where this asset appears in the account's own text
// (cashtag, bare symbol of length ≥ 4, or alias). Retweets are not mentions:
// they must not refresh last_mentioned. Quoted text is not part of `content`.
export function latestRawMention(tweets: StanceTweet[], ticker: string, aliases?: string[]): string | null {
  const patterns = mentionPatterns(ticker, aliases);
  let latest = 0;
  for (const t of tweets) {
    if (isPureRetweet(t)) continue;
    const c = t.content || '';
    if (ownTextMentions(c, patterns)) {
      const ts = new Date(t.posted_at).getTime();
      if (!Number.isNaN(ts) && ts > latest) latest = ts;
    }
  }
  return latest ? new Date(latest).toISOString().split('T')[0] : null;
}

// Earliest own-text mention in this batch, as a full ISO timestamp. This anchors
// a new position's entry (first tradable price at/after this instant). A retweet
// must not set entry_at or entry_price. Null when the account never says it.
export function earliestRawMention(tweets: StanceTweet[], ticker: string, aliases?: string[]): string | null {
  const patterns = mentionPatterns(ticker, aliases);
  let earliest = Infinity;
  for (const t of tweets) {
    if (isPureRetweet(t)) continue;
    const c = t.content || '';
    if (ownTextMentions(c, patterns)) {
      const ts = new Date(t.posted_at).getTime();
      if (!Number.isNaN(ts) && ts < earliest) earliest = ts;
    }
  }
  return Number.isFinite(earliest) ? new Date(earliest).toISOString() : null;
}

// Own-text mentions on a day strictly after `afterDate` (YYYY-MM-DD). The
// watermark keeps re-scans of the same window from double-counting. Retweets
// do not increment the count.
export function countRawMentions(
  tweets: StanceTweet[],
  ticker: string,
  aliases: string[] | undefined,
  afterDate?: string | null,
): number {
  const patterns = mentionPatterns(ticker, aliases);
  const after = (afterDate || '').slice(0, 10);
  let count = 0;
  for (const t of tweets) {
    if (isPureRetweet(t)) continue;
    const day = (t.posted_at || '').slice(0, 10);
    if (day <= after) continue;
    const c = t.content || '';
    if (ownTextMentions(c, patterns)) count++;
  }
  return count;
}

export function ownCashtagCounts(tweets: StanceTweet[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const t of tweets) {
    if (isPureRetweet(t)) continue;
    const matches = (t.content || '').matchAll(/\$([A-Z]{1,6}(?:\.[A-Z]{1,3})?)\b/g);
    for (const m of matches) {
      const sym = m[1].toUpperCase();
      counts.set(sym, (counts.get(sym) || 0) + 1);
    }
  }
  return counts;
}

function resolveQuote(tweet: StanceTweet): { text: string | null; author: string | null } {
  const fromRaw = quoteFromRaw(tweet.raw_data);
  const explicit = tweet.quoted_tweet_content?.trim();
  const text = explicit || fromRaw.text;
  const author = tweet.quote_author?.replace(/^@/, '').trim() || fromRaw.author;
  return { text: text || null, author: author || null };
}

// One quoted tweet in the wild was 24,837 characters. Cap what the model sees.
export const QUOTED_TEXT_MAX_CHARS = 1500;

export function capQuotedText(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= QUOTED_TEXT_MAX_CHARS) return flat;
  return `${flat.slice(0, QUOTED_TEXT_MAX_CHARS - 1)}…`;
}

/**
 * True when the ticker shows up in someone else's quoted text and nowhere in
 * this account's own words. Retweets are not quotes by this account. Used to
 * refuse an entry price: a quoted-only mention is not their call.
 */
export function quotedTextOnlyEvidence(tweets: StanceTweet[], ticker: string, aliases?: string[]): boolean {
  const patterns = mentionPatterns(ticker, aliases);
  let own = false;
  let quoted = false;
  for (const t of tweets) {
    if (isPureRetweet(t)) continue;
    if (ownTextMentions(t.content || '', patterns)) own = true;
    const quote = resolveQuote(t);
    if (quote.text && ownTextMentions(quote.text, patterns)) quoted = true;
  }
  return quoted && !own;
}

/** Extraction input. Pure retweets are omitted. Quote text is labelled as someone else's. */
export function formatExtractionTweetBlock(tweets: StanceTweet[]): string {
  return tweets
    .filter((t) => !isPureRetweet(t))
    .sort((a, b) => new Date(b.posted_at).getTime() - new Date(a.posted_at).getTime())
    .map((t) => {
      const when = new Date(t.posted_at).toLocaleDateString();
      const head = `[${when} — ${t.likes ?? 0}L/${t.retweets ?? 0}RT] ${t.content}`;
      const quote = resolveQuote(t);
      if (!quote.text) return head;
      const who = quote.author ? `@${quote.author}` : 'another account';
      const quoted = capQuotedText(quote.text);
      return `${head}\n  > Quoting ${who} (not this account's words): "${quoted}"`;
    })
    .join('\n');
}
