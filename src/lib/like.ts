/**
 * Escape a literal for a SQL LIKE / ILIKE pattern.
 * `%`, `_`, `\`, and `"` cannot act as wildcards or break out of a quoted filter value.
 * `src/lib/mcp/guard.ts` re-exports this for handle lookups. Ticker reads use it
 * inside a grammar-checked ILIKE so `_` is literal and mixed-case themes still match.
 */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_"]/g, (ch) => `\\${ch}`);
}
