/**
 * Past dispatches go back into the writer's prompt so it avoids repeating itself. Dec 14 2026:
 * the writer used them as evidence instead. One account's failed login (Dec 8) became "Fidelity
 * breached" and was then restated daily from our own earlier issues. Sentences making damaging
 * claims are removed from that context, so such a claim needs a current post behind it.
 */
const DAMAGING =
  /\b(breach\w*|hack(?:s|ed|ers?|ing)?|cyber\w*|data theft|fraud\w*|insolven\w*|bankrupt\w*|insiders?\b[^.]{0,40}\b(?:sell\w*|sold|dump\w*)|lawsuits?|sued|indict\w*|embezzl\w*|ponzi|collaps\w*|contagion|cryptography cascade)\b/i;

export function stripDamagingClaims(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      if (!DAMAGING.test(line)) return line;
      // Split on sentence ends only, so "$1.5B" and "U.S." style dots inside a token survive.
      const kept = line.split(/(?<=[.!?])\s+(?=[A-Z$@*"(])/).filter((s) => !DAMAGING.test(s));
      return kept.join(' ');
    })
    .filter((line, i, all) => line.trim() !== '' || all[i - 1]?.trim() !== '')
    .join('\n');
}
