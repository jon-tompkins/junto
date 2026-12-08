/**
 * Escape a literal for a SQL LIKE / ILIKE pattern.
 * `%`, `_`, `\`, and `"` cannot act as wildcards or break out of a quoted filter value.
 * Ticker lookups use exact `.in()` / `.eq()` keys instead of building a filter string.
 * A copy of this also lives in PR #182 (`src/lib/mcp/guard.ts`); the two modules do not share a name.
 */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_"]/g, (ch) => `\\${ch}`);
}
