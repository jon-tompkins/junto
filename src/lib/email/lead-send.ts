// Sends the lead "read" email (initial on signup, then weekly from /api/cron/lead-digest).
// Every send carries a signed one-click unsubscribe link (token userId = 'lead', newsletter slot =
// waitlist row id), handled by /api/email/unsubscribe.
import { tickerMatchPatterns } from '@/lib/instruments';
import { signUnsubscribeToken } from '@/lib/email/unsubscribe-token';
import { dispatchReadEmail, leadUnsubUrl, marketReadEmail, tickerReadEmail, type LeadEmail, type LeadSource } from '@/lib/email/lead-read';

export interface LeadRow { id?: string | null; email: string; source: LeadSource | string | null; subject: string | null }

/** Build the email for a lead; `weekly` adds the last-7-days changes. Null = nothing to send. */
export async function buildLeadEmail(lead: LeadRow, weekly = false, now = new Date()): Promise<LeadEmail | null> {
  const unsub = lead.id ? leadUnsubUrl(signUnsubscribeToken('lead', lead.id)) : undefined;
  if (lead.source === 'ticker' && lead.subject && tickerMatchPatterns(lead.subject)) {
    const { getTickers } = await import('@/lib/connector/tickers');
    const r = await getTickers({ tickers: [lead.subject], voices_per_ticker: 0 });
    let week;
    if (weekly) {
      const { getChanges } = await import('@/lib/connector/changes');
      const since = new Date(now.getTime() - 7 * 864e5).toISOString().slice(0, 10);
      const c = await getChanges({ tickers: [lead.subject], since }, now);
      week = (c.tickers?.[0] ?? {}) as any;
    }
    return tickerReadEmail(r.tickers[0] as any, unsub, week);
  }
  if (lead.source === 'pulse') {
    const { GET } = await import('@/app/api/public/v1/macro/route');
    return marketReadEmail(await (await GET()).json(), unsub, weekly);
  }
  if (lead.source === 'dispatch' && lead.subject) {
    const { getNewsletterById } = await import('@/lib/db/newsletters-v2');
    const { getRunsByNewsletter } = await import('@/lib/db/newsletter-runs');
    const nl = await getNewsletterById(lead.subject).catch(() => null);
    if (!nl?.is_public) return null;
    const run = (await getRunsByNewsletter(nl.id, 10)).find((r) => r.status === 'delivered' && r.content);
    if (!run?.content) return null;
    // Weekly: only when there's an issue the lead hasn't been sent yet (newer than ~a week).
    if (weekly && run.generated_at && Date.parse(run.generated_at) < now.getTime() - 7 * 864e5) return null;
    return dispatchReadEmail(
      { name: nl.name, newsletterId: nl.id, runId: run.id, subject: run.subject ?? null, content: run.content, date: run.generated_at ?? null },
      unsub, weekly,
    );
  }
  return null;
}

export async function sendLeadRead(lead: LeadRow, weekly = false): Promise<boolean> {
  const mail = await buildLeadEmail(lead, weekly);
  if (!mail) return false;
  const { getResend } = await import('@/lib/email/client');
  const { config } = await import('@/lib/utils/config');
  const from = config.resend.fromEmail || 'Junto <briefing@myjunto.xyz>';
  const unsub = lead.id ? leadUnsubUrl(signUnsubscribeToken('lead', lead.id)) : null;
  const { error } = await getResend().emails.send({
    from, to: lead.email, subject: mail.subject, html: mail.html, text: mail.text,
    headers: unsub ? { 'List-Unsubscribe': `<${unsub}>, <mailto:unsubscribe@myjunto.xyz>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : undefined,
  });
  if (error) throw new Error(error.message);
  return true;
}
