// One-off "read" email for a visitor who typed their address into the signup block on a
// public ticker page or /pulse. It sends the current read once, right away. There's no list
// and no follow-up: the visitor signs in if they want the daily brief. The address goes in
// `waitlist` (tagged with source/subject) so we can see which pages convert.
import { PHASE_LABEL, type Phase } from '@/lib/technicals/phase';

export const LEAD_SOURCES = ['analyst', 'ticker', 'pulse', 'calls'] as const;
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
  'You got this because this address was entered at myjunto.xyz. It is a one-time email: we will not send more unless you sign in. Stances are opinions from public posts, not advice.';

function render(subject: string, lines: string[], cta: { label: string; href: string }): LeadEmail {
  const text = [...lines, '', `${cta.label}: ${cta.href}`, '', FOOTER].join('\n');
  const body = lines.map((l) => (l === '' ? '<br>' : `<p style="margin:0 0 8px">${esc(l)}</p>`)).join('');
  const html = `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#1a1a1a;max-width:560px;margin:0 auto;padding:16px">
<h2 style="margin:0 0 12px">${esc(subject)}</h2>${body}
<p style="margin:20px 0"><a href="${esc(cta.href)}" style="background:#b08d57;color:#111;padding:10px 16px;border-radius:4px;text-decoration:none;font-weight:600">${esc(cta.label)}</a></p>
<p style="font-size:11px;color:#777">${esc(FOOTER)}</p></body></html>`;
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

export function tickerReadEmail(r: TickerReadInput): LeadEmail {
  const t = r.ticker;
  const href = `${BASE}/tickers/${encodeURIComponent(t)}`;
  if (!r.found) {
    return render(`$${t} on myJunto`, [`We don't have a read on $${t} yet: it isn't in the trend universe and no tracked voice has a live view.`], { label: 'Browse what voices are saying', href: `${BASE}/pulse` });
  }
  const lines: string[] = [];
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
  return render(`The $${t} read`, lines, { label: `See the full $${t} page`, href });
}

/** Minimal shape of the public macro bundle (api/public/v1/macro). */
export interface MarketReadInput {
  market?: Array<{ ticker: string; label?: string | null; phase?: string | null; chg20d?: number | null }>;
  macro?: Array<{ asset: string; bull: number; bear: number }>;
}

export function marketReadEmail(j: MarketReadInput): LeadEmail {
  const lines: string[] = ['Trend phase on the big markets:'];
  for (const m of (j.market ?? []).slice(0, 8)) lines.push(`${m.label ?? m.ticker} (${m.ticker}): ${phaseName(m.phase)}, ${pct(m.chg20d)} over a month`);
  const lean = (j.macro ?? []).filter((x) => x.bull + x.bear > 0).slice(0, 6);
  if (lean.length) {
    lines.push('', 'How tracked voices lean:');
    for (const x of lean) lines.push(`${x.asset}: ${x.bull} bullish, ${x.bear} bearish`);
  }
  lines.push('', 'Sign in free and myJunto sends a short brief every morning on the markets and names you track.');
  return render("Today's market read", lines, { label: 'Open the live pulse', href: `${BASE}/pulse` });
}
