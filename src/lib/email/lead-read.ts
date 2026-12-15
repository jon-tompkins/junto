// "Read" emails for a visitor who typed their address into the signup block on a public ticker
// page or /pulse: the current read right away, then a short weekly update (what changed on that
// ticker / the big markets) until they unsubscribe. The address lives in `waitlist` (tagged with
// source/subject); `unsubscribed_at` stops the weekly, `last_digest_at` paces it.
import type { ChangeEvent } from '@/lib/connector/changes';
import { PHASE_LABEL, type Phase } from '@/lib/technicals/phase';

export const LEAD_SOURCES = ['analyst', 'ticker', 'pulse', 'calls', 'dispatch'] as const;
export type LeadSource = (typeof LEAD_SOURCES)[number];

const BASE = 'https://www.myjunto.xyz';

export interface LeadEmail {
  subject: string;
  text: string;
  html: string;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const phaseName = (p: string | null | undefined) => (p && (PHASE_LABEL as Record<string, string>)[p as Phase]) || 'no phase yet';
const pct = (v: number | null | undefined) => (typeof v === 'number' && Number.isFinite(v) ? `${v > 0 ? '+' : ''}${v.toFixed(1)}%` : 'n/a');

const FOOTER =
  'You got this because this address was entered at myjunto.xyz. You get one short update a week; unsubscribe any time. Stances are opinions from public posts, not advice.';

function render(subject: string, lines: string[], cta: { label: string; href: string }, unsubUrl?: string): LeadEmail {
  const text = [...lines, '', `${cta.label}: ${cta.href}`, '', FOOTER, ...(unsubUrl ? [`Unsubscribe: ${unsubUrl}`] : [])].join('\n');
  const body = lines.map((l) => (l === '' ? '<br>' : `<p style="margin:0 0 8px">${esc(l)}</p>`)).join('');
  const html = `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#1a1a1a;max-width:560px;margin:0 auto;padding:16px">
<h2 style="margin:0 0 12px">${esc(subject)}</h2>${body}
<p style="margin:20px 0"><a href="${esc(cta.href)}" style="background:#b08d57;color:#111;padding:10px 16px;border-radius:4px;text-decoration:none;font-weight:600">${esc(cta.label)}</a></p>
<p style="font-size:11px;color:#777">${esc(FOOTER)}${unsubUrl ? ` <a href="${esc(unsubUrl)}" style="color:#777">Unsubscribe</a>` : ''}</p></body></html>`;
  return { subject, text, html };
}

/** Minimal shape of one get_tickers entry (connector/tickers.ts). */
export interface TickerReadInput {
  ticker: string;
  found: boolean;
  phase?: string | null;
  sector_phase?: string | null;
  sector_etf?: string | null;
  chg_1m_pct?: number | null;
  crowd?: string;
  voices?: { bull: number; bear: number; neutral: number } | null;
  reliable_voices?: Array<{ handle: string; stance: string | null; hit_rate: number | null; scored_calls: number; smart_money: boolean }>;
  trend?: { voices_mentioning?: { last_7d: number; prior_7d: number } };
}

export function tickerReadEmail(r: TickerReadInput, unsubUrl?: string, week?: WeekChanges): LeadEmail {
  const t = r.ticker;
  const href = `${BASE}/tickers/${encodeURIComponent(t)}`;
  if (!r.found) {
    return render(`$${t} on myJunto`, [`We don't have a read on $${t} yet: it isn't in the trend universe and no tracked voice has a live view.`], { label: 'Browse what voices are saying', href: `${BASE}/pulse` }, unsubUrl);
  }
  const lines: string[] = week ? weekLines(week) : [];
  lines.push(`Trend: ${phaseName(r.phase)}${typeof r.chg_1m_pct === 'number' ? ` (${pct(r.chg_1m_pct)} over a month)` : ''}.${r.sector_etf ? ` Sector (${r.sector_etf}): ${phaseName(r.sector_phase)}.` : ''}`);
  if (r.voices) {
    lines.push(`Tracked voices: ${r.voices.bull} bullish, ${r.voices.bear} bearish, ${r.voices.neutral} neutral. Crowd lean: ${r.crowd ?? 'quiet'}.`);
  } else {
    lines.push('No tracked voice has a live view on it right now.');
  }
  const m = r.trend?.voices_mentioning;
  if (m && m.last_7d + m.prior_7d > 0) lines.push(`Voices mentioning it: ${m.last_7d} this week vs ${m.prior_7d} the week before.`);
  const rel = (r.reliable_voices ?? []).slice(0, 3);
  if (rel.length) {
    lines.push('', 'Most reliable voices on it:');
    for (const v of rel) {
      lines.push(`@${v.handle}: ${v.stance ?? 'no stance'}, ${v.hit_rate != null ? Math.round(v.hit_rate * 100) : '?'}% hit rate over ${v.scored_calls} scored calls${v.smart_money ? ' (smart money)' : ''}`);
    }
  }
  lines.push('', `Sign in free and myJunto sends a short brief every morning on $${t} and anything else you track.`);
  return render(week ? `$${t} this week` : `The $${t} read`, lines, { label: `See the full $${t} page`, href }, unsubUrl);
}

/** Minimal shape of the public macro bundle (api/public/v1/macro). */
export interface MarketReadInput {
  market?: Array<{ ticker: string; label?: string | null; phase?: string | null; chg20d?: number | null }>;
  macro?: Array<{ asset: string; bull: number; bear: number }>;
}

export function marketReadEmail(j: MarketReadInput, unsubUrl?: string, weekly = false): LeadEmail {
  const lines: string[] = ['Trend phase on the big markets:'];
  for (const m of (j.market ?? []).slice(0, 8)) lines.push(`${m.label ?? m.ticker} (${m.ticker}): ${phaseName(m.phase)}, ${pct(m.chg20d)} over a month`);
  const lean = (j.macro ?? []).filter((x) => x.bull + x.bear > 0).slice(0, 6);
  if (lean.length) {
    lines.push('', 'How tracked voices lean:');
    for (const x of lean) lines.push(`${x.asset}: ${x.bull} bullish, ${x.bear} bearish`);
  }
  lines.push('', 'Sign in free and myJunto sends a short brief every morning on the markets and names you track.');
  return render(weekly ? 'The market this week' : "Today's market read", lines, { label: 'Open the live pulse', href: `${BASE}/pulse` }, unsubUrl);
}

/** One ticker's get_changes entry (connector/changes.ts), trimmed to what the weekly needs. */
export interface WeekChanges {
  summary?: string;
  changes?: ChangeEvent[];
}

function weekLines(w: WeekChanges): string[] {
  const out = [`This week: ${w.summary || 'quiet, nothing new.'}`];
  for (const e of (w.changes ?? []).slice(0, 5)) {
    if (e.type === 'phase_change') { out.push(`• ${e.date}: trend turned ${phaseName(e.from_phase)} → ${phaseName(e.to_phase)}`); continue; }
    const who = `@${e.voice}${e.smart_money ? ' (smart money)' : ''}`;
    if (e.type === 'new_call') out.push(`• ${e.date}: ${who} made a ${e.stance} call`);
    else if (e.type === 'stance_flip') out.push(`• ${e.date}: ${who} flipped ${e.from_stance} → ${e.to_stance}`);
    else out.push(`• ${e.date}: ${who}'s ${e.stance} call closed (${pct(e.return_pct)})`);
  }
  out.push('', 'Where it stands now:');
  return out;
}

export function leadUnsubUrl(token: string): string {
  return `${BASE}/api/email/unsubscribe?token=${encodeURIComponent(token)}`;
}

/** Markdown → plain paragraphs, trimmed to roughly `max` chars on a paragraph boundary. */
export function dispatchExcerpt(md: string, max = 900): string[] {
  const paras = md
    .replace(/<[^>]+>/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .split(/\n\s*\n/)
    .map((p) => p.replace(/^#+\s*/gm, '').replace(/[*_`~]+/g, '').replace(/^\s*[-•]\s+/gm, '• ').replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean);
  const out: string[] = [];
  let n = 0;
  for (const p of paras) {
    if (n && n + p.length > max) break;
    out.push(p.length > max ? `${p.slice(0, max).replace(/\s+\S*$/, '')}…` : p);
    n += p.length;
  }
  return out;
}

/** The newest issue of a public dispatch: opening paragraphs + a link to the full issue. */
export function dispatchReadEmail(
  d: { name: string; newsletterId: string; runId: string; subject: string | null; content: string; date: string | null },
  unsubUrl?: string,
  weekly = false,
): LeadEmail {
  const lines: string[] = [];
  if (d.subject) lines.push(d.subject, '');
  lines.push(...dispatchExcerpt(d.content));
  lines.push('', `Sign in free to get every ${d.name} issue as it comes out, and build one from the accounts you follow.`);
  const subject = `${d.name}${weekly ? ': this week\'s latest issue' : ': the latest issue'}`;
  return render(subject, lines, { label: 'Read the full issue', href: `${BASE}/newsletter/${d.newsletterId}/${d.runId}` }, unsubUrl);
}
