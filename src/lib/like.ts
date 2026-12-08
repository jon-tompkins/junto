/**
 * Escape a literal for a SQL LIKE / ILIKE pattern.
 * `%`, `_`, `\`, and `"` cannot act as wildcards or break out of a quoted filter value.
 * `src/lib/mcp/guard.ts` re-exports this for handle lookups. Ticker reads use exact
 * `.in()` / `.eq()` keys from `tickerQueryKeys` instead of a filter string.
 */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_"]/g, (ch) => `\\${ch}`);
}
