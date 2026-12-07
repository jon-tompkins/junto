/**
 * Detects a model that refused the brief or narrated its own filtering
 * instead of writing one. Biotech + AI Investors (from Nov 30 2026) opened
 * every send with "I cannot write this dispatch" and a source-by-source
 * off-scope audit. Crypto VC Radar did it once ("I've reviewed the full
 * dataset… heavily off-scope") and then appended a normal section, which
 * still went out. Those must never be stored as a deliverable brief.
 *
 * Matching is on the opening, not the whole body, so a real briefing that
 * quotes a refusal or mentions "off-scope" once is left alone.
 */

/** error_message stored on the skipped newsletter_runs row. */
export const WRITER_REFUSAL_REASON = 'Writer refusal — quiet day';

const REFUSAL_OPENING =
  /^(?:i cannot write\b|i can't write\b|i can not write\b|i am unable\b|i'm unable\b|i am not able\b|i'm not able\b|i(?:'ve| have) reviewed the full dataset\b|i(?:'ve| have) reviewed the (?:full )?(?:dataset|source material|feed|sources|tweets)\b|as an ai\b|as a language model\b|i (?:must|will|have to) (?:decline|refuse)\b)/i;

/**
 * After a real section header, only an unmistakable refusal sentence counts.
 * "I am unable to find a bid" is a quiet-day line, not a refusal.
 */
const REFUSAL_AFTER_HEADER =
  /^(?:i cannot write (?:this |the |a )?(?:dispatch|brief(?:ing)?|newsletter)\b|i can't write (?:this |the |a )?(?:dispatch|brief(?:ing)?|newsletter)\b|i can not write (?:this |the |a )?(?:dispatch|brief(?:ing)?|newsletter)\b|i(?:'ve| have) reviewed the full dataset\b|i am unable to (?:write|produce|generate|complete) (?:this |the |a )?(?:dispatch|brief(?:ing)?|newsletter)\b|i'm unable to (?:write|produce|generate|complete) (?:this |the |a )?(?:dispatch|brief(?:ing)?|newsletter)\b)/i;

/** A real brief leads with one of these. Custom quiet-day copy still uses them. */
const BRIEFING_HEADER =
  /(?:^|\n)[ \t]*(?:#{1,3}[ \t]*)?(?:\*\*)?(?:The Signal|Executive View|What's Moving|Watchlist movers|From your sources)(?:\*\*)?[ \t]*(?=\n|$)/i;

export function isWriterRefusal(text: string | null | undefined): boolean {
  if (!text?.trim()) return false;
  const lead = normalizeLead(text).slice(0, 1800);
  if (!lead) return false;
  if (opensWithRefusal(lead)) return true;

  const headerAt = lead.search(BRIEFING_HEADER);
  const preamble = (headerAt <= 0 ? '' : lead.slice(0, headerAt)).trim();
  const afterHeader = headerAt === -1 ? '' : lead.slice(headerAt).replace(BRIEFING_HEADER, '').trim();

  // "**The Signal**" then "I cannot write this dispatch" is still a refusal.
  // A quiet-day sentence ("I am unable to find a bid") is not.
  if (afterHeader && opensWithRefusal(afterHeader, REFUSAL_AFTER_HEADER)) return true;
  // Meta audit in front of a later, normal-looking section (Crypto VC Radar).
  if (preamble && isMetaAudit(preamble)) return true;
  // No briefing header at all: the whole opening is the model talking about the task.
  if (headerAt === -1 && isMetaAudit(lead)) return true;
  return false;
}

/** Subject or body. Checked separately so a normal subject can't hide a refusal opening. */
export function isDispatchRefusal(
  subject: string | null | undefined,
  content: string | null | undefined,
): boolean {
  return isWriterRefusal(content) || isWriterRefusal(subject);
}

function normalizeLead(text: string): string {
  let s = text.replace(/\r\n/g, '\n').replace(/\u00a0/g, ' ').trim();
  s = s.replace(/^(?:\*\*)?(?:SUBJECT|Subject)(?:\*\*)?:\s*[^\n]*(?:\n+|$)/i, '').trim();
  s = s.replace(/^(?:---[ \t]*\n+)+/, '').trim();
  return s;
}

function opensWithRefusal(text: string, pattern: RegExp = REFUSAL_OPENING): boolean {
  const unwrapped = text.replace(/^\*\*([^*\n]+)\*\*/, '$1').trim();
  return pattern.test(unwrapped);
}

function isMetaAudit(text: string): boolean {
  if (/in-scope scan/i.test(text)) return true;
  const offScope = text.match(/off-scope/gi)?.length ?? 0;
  const firstPerson = /^(?:i\b|i')/i.test(text);
  if (/heavily off-scope/i.test(text) && (firstPerson || /here(?:'s| is) the situation/i.test(text))) return true;
  if (/here(?:'s| is) the situation/i.test(text) && (offScope >= 1 || /dataset/i.test(text))) return true;
  if (firstPerson && offScope >= 2 && /\b(?:dispatch|dataset|scope|write)\b/i.test(text)) return true;
  if (firstPerson && /\b(?:this dispatch|the dispatch|full dataset|will not write|won't write)\b/i.test(text) && /\b(?:cannot|can't|unable|refuse|off-scope|because|reason)\b/i.test(text)) {
    return true;
  }
  return false;
}
