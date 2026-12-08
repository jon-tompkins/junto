/**
 * When an open position stops counting as current.
 *
 * Profile synthesis drops a position after POSITION_EXPIRY_DAYS without a
 * mention, but only when that source is re-synthesized — which requires new
 * tweets. Quiet accounts therefore keep ancient rows in `source_positions`
 * and in the profile JSON forever. Read paths treat a position as inactive
 * once it is past this same window, so surfaces agree whether or not the
 * source has tweeted.
 *
 * Age is whole UTC days from the date portion of `last_mentioned`, falling
 * back to `since` only when the row was never restated. A missing date is
 * not current: we will not present an undated row as a live call.
 *
 * Closed-call rows in `source_call_outcomes` are a different table and are
 * not filtered here. Hit rate and realized alpha stay on that history.
 *
 * SMART_MONEY open calls use a shorter window (SMART_MONEY_OPEN_FRESH_DAYS).
 * A call can still be shown as an open position until day 60 (the existing
 * UI already tags day 30+ as cooling/stale) but it is not evidence of a
 * current book. Dec 2026: krugman87 held the badge on 12/12 eligible opens
 * that were all >30 days silent. 60 days would have left that badge in
 * place. Closed calls still count in full regardless of age.
 */

export const POSITION_EXPIRY_DAYS = 60;

/** Open calls older than this do not count toward SMART_MONEY. See file comment. */
export const SMART_MONEY_OPEN_FRESH_DAYS = 30;

export interface PositionTimestamps {
  last_mentioned?: string | null;
  since?: string | null;
}

/** YYYY-MM-DD the staleness clock runs from, or null when neither date is usable. */
export function positionReferenceDate(pos: PositionTimestamps): string | null {
  const raw = pos.last_mentioned || pos.since;
  if (!raw) return null;
  const day = String(raw).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
}

/** Whole UTC days since the reference date. Null when the row has no date. */
export function positionAgeDays(pos: PositionTimestamps, now = Date.now()): number | null {
  const ref = positionReferenceDate(pos);
  if (!ref) return null;
  const t = Date.parse(`${ref}T00:00:00Z`);
  if (Number.isNaN(t)) return null;
  return Math.floor((now - t) / 86_400_000);
}

/**
 * Still an open position. Matches synthesis: kept while age < POSITION_EXPIRY_DAYS,
 * dropped once age >= POSITION_EXPIRY_DAYS.
 */
export function isPositionActive(pos: PositionTimestamps, now = Date.now()): boolean {
  const age = positionAgeDays(pos, now);
  return age != null && age < POSITION_EXPIRY_DAYS;
}

export function isPositionExpired(pos: PositionTimestamps, now = Date.now()): boolean {
  return !isPositionActive(pos, now);
}

/**
 * Eligible to weight an open SMART_MONEY call. Age is last_mentioned (else since).
 * Older than SMART_MONEY_OPEN_FRESH_DAYS — including rows already past expiry — is not fresh.
 */
export function isOpenCallFresh(pos: PositionTimestamps, now = Date.now()): boolean {
  const age = positionAgeDays(pos, now);
  return age != null && age <= SMART_MONEY_OPEN_FRESH_DAYS;
}

/**
 * Inclusive YYYY-MM-DD lower bound for an active `last_mentioned`.
 * A SQL `.gte('last_mentioned', positionActiveSince(now))` matches `isPositionActive`
 * for date-only values. Rows with a null last_mentioned and a fresh `since` need
 * the in-memory check; `gte` drops nulls.
 */
export function positionActiveSince(now = Date.now()): string {
  const today = new Date(now).toISOString().slice(0, 10);
  let cursor = Date.parse(`${today}T00:00:00Z`);
  let oldest = today;
  for (let i = 0; i <= POSITION_EXPIRY_DAYS + 1; i++) {
    const day = new Date(cursor).toISOString().slice(0, 10);
    if (!isPositionActive({ last_mentioned: day }, now)) break;
    oldest = day;
    cursor -= 86_400_000;
  }
  return oldest;
}

/** Positions a reader may show as current. Expired keys are omitted; nothing is rewritten. */
export function activePositions<T extends PositionTimestamps>(
  positions: Record<string, T> | null | undefined,
  now = Date.now(),
): Record<string, T> {
  const out: Record<string, T> = {};
  if (!positions) return out;
  for (const [ticker, pos] of Object.entries(positions)) {
    // The profile JSON stores an unscored `supports` array under one key.
    // It has no stance clock and must not be returned as a position.
    if (!pos || typeof pos !== 'object' || Array.isArray(pos)) continue;
    if (isPositionActive(pos, now)) out[ticker] = pos;
  }
  return out;
}
