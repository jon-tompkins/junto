import names from './ticker-names.json';

const NAMES = names as Record<string, string>;

/**
 * Dec 14 2026: briefs called $SKHY "SkyHigh" (it is SK hynix), $LPTH "L3Harris"
 * (LightPath) and $TPR "TerraPower" (Tapestry). The writer was guessing names from the
 * letters, and past issues fed the wrong name back in the next day. Give it the real
 * names for the cashtags in front of it, and tell it not to guess the rest.
 */
export function tickerNamesBlock(promptText: string): string {
  const symbols = new Set([...promptText.matchAll(/\$([A-Za-z]{1,5})\b/g)].map((m) => m[1].toUpperCase()));
  const known = [...symbols].filter((s) => Object.hasOwn(NAMES, s)).sort();
  return `## TICKER NAMES
Never guess what a ticker stands for. Write a company or token name next to a ticker only if it is listed here or a current post states it. Otherwise write the ticker alone. Past dispatches are not a source for names: some had them wrong. If a post is about a private company, use its name and no ticker.${
    known.length
      ? `\nUS listings (if a post clearly means a crypto token with the same symbol, ignore the listing):\n${known.map((s) => `$${s} = ${NAMES[s]}`).join('\n')}`
      : ''
  }`;
}
