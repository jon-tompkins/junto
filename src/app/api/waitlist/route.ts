import { NextRequest, NextResponse, after } from 'next/server';
import { createHash } from 'crypto';
import { getSupabase } from '@/lib/db/client';
import { consumeRateLimit } from '@/lib/rate-limit';
import { sendAlert } from '@/lib/alerts';
import { tickerMatchPatterns } from '@/lib/instruments';
import { LEAD_SOURCES, marketReadEmail, tickerReadEmail, type LeadSource } from '@/lib/email/lead-read';

// Email capture from the signed-out signup block (ticker / analyst / calls pages, /pulse).
// Ticker and pulse signups get the current read emailed once, right away. That happens only on a
// fresh insert: a repeat address gets nothing, so the form can't be used to mail-bomb someone.
// Ops gets a Telegram ping per new lead (source + subject only, never the address).

const PER_IP_PER_HOUR = 5;

export async function POST(request: NextRequest) {
  try {
    const ip = (request.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || 'unknown';
    const ipKey = createHash('sha256').update(ip).digest('hex').slice(0, 16);
    if (!consumeRateLimit(`waitlist:${ipKey}`, PER_IP_PER_HOUR, 3_600_000).allowed) {
      return NextResponse.json({ error: 'Too many signups from here. Try again later.' }, { status: 429 });
    }

    const { email, twitter_handle, source, subject } = await request.json();

    if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      return NextResponse.json({ error: 'Valid email required' }, { status: 400 });
    }

    const src: LeadSource | null = (LEAD_SOURCES as readonly string[]).includes(source) ? (source as LeadSource) : null;
    const subj = typeof subject === 'string' ? subject.trim().slice(0, 80) : null;
    const address = email.toLowerCase().trim();

    const supabase = getSupabase();
    const { error } = await supabase.from('waitlist').insert({
      email: address,
      twitter_handle: typeof twitter_handle === 'string' ? twitter_handle.slice(0, 40) : null,
      source: src,
      subject: subj,
    });

    if (error) {
      if (error.code === '23505') {
        return NextResponse.json({ error: 'Already on the list' }, { status: 400 });
      }
      console.error('Waitlist error:', error);
      throw error;
    }

    after(async () => {
      await sendAlert({ key: `lead:${src}:${subj}:${Date.now()}`, route: '/api/waitlist', status: 'lead', reason: `New email lead from ${src ?? 'unknown'}${subj ? ` (${subj})` : ''}` });
      await sendLeadRead(address, src, subj).catch((e) => console.error('[waitlist] read email failed', e instanceof Error ? e.message : e));
    });

    return NextResponse.json({ success: true, emailed: src === 'ticker' || src === 'pulse' });
  } catch (error) {
    console.error('Waitlist error:', error);
    return NextResponse.json({ error: 'Something went wrong' }, { status: 500 });
  }
}

async function sendLeadRead(to: string, src: LeadSource | null, subject: string | null) {
  let mail;
  if (src === 'ticker' && subject && tickerMatchPatterns(subject)) {
    const { getTickers } = await import('@/lib/connector/tickers');
    const r = await getTickers({ tickers: [subject], voices_per_ticker: 0 });
    mail = tickerReadEmail(r.tickers[0] as any);
  } else if (src === 'pulse') {
    const { GET } = await import('@/app/api/public/v1/macro/route');
    mail = marketReadEmail(await (await GET()).json());
  } else {
    return;
  }
  const { getResend } = await import('@/lib/email/client');
  const { config } = await import('@/lib/utils/config');
  const from = config.resend.fromEmail || 'Junto <briefing@myjunto.xyz>';
  const { error } = await getResend().emails.send({ from, to, subject: mail.subject, html: mail.html, text: mail.text });
  if (error) throw new Error(error.message);
}
