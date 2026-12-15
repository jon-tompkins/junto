import { NextRequest, NextResponse, after } from 'next/server';
import { createHash } from 'crypto';
import { getSupabase } from '@/lib/db/client';
import { consumeRateLimit } from '@/lib/rate-limit';
import { sendAlert } from '@/lib/alerts';
import { LEAD_SOURCES, type LeadSource } from '@/lib/email/lead-read';
import { sendLeadRead } from '@/lib/email/lead-send';

// Email capture from the signed-out signup block (ticker / analyst / calls pages, /pulse).
// Ticker, pulse and dispatch signups get the current read emailed right away (only on a fresh insert: a
// repeat address gets nothing, so the form can't be used to mail-bomb someone), then a weekly
// update from /api/cron/lead-digest until they unsubscribe.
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
    const { data: row, error } = await supabase.from('waitlist').insert({
      email: address,
      twitter_handle: typeof twitter_handle === 'string' ? twitter_handle.slice(0, 40) : null,
      source: src,
      subject: subj,
    }).select('id').single();

    if (error) {
      if (error.code === '23505') {
        return NextResponse.json({ error: 'Already on the list' }, { status: 400 });
      }
      console.error('Waitlist error:', error);
      throw error;
    }

    after(async () => {
      await sendAlert({ key: `lead:${src}:${subj}:${Date.now()}`, route: '/api/waitlist', status: 'lead', reason: `New email lead from ${src ?? 'unknown'}${subj ? ` (${subj})` : ''}` });
      await sendLeadRead({ id: row?.id, email: address, source: src, subject: subj }).catch((e) => console.error('[waitlist] read email failed', e instanceof Error ? e.message : e));
    });

    return NextResponse.json({ success: true, emailed: src === 'ticker' || src === 'pulse' || src === 'dispatch' });
  } catch (error) {
    console.error('Waitlist error:', error);
    return NextResponse.json({ error: 'Something went wrong' }, { status: 500 });
  }
}
