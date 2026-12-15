'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useSession } from 'next-auth/react';

// Signup block for the public, search-indexed pages (ticker + analyst pages are where
// organic traffic lands, and they had no way in). Only shown to signed-out visitors.
// Clicks are logged as a virtual page view at /cta/<context>/<subject> through the
// existing first-party tracker, so conversion = those rows ÷ views of the host pages.
export function SignupCTA({ context, subject, label, compact = false, narrow = false, fallback = null }: {
  context: 'ticker' | 'analyst' | 'calls' | 'pulse' | 'dispatch';
  subject: string;
  /** Display name when `subject` is an id (dispatch: subject = newsletter id, label = its name). */
  label?: string;
  /** One-line version for placement near the top of a page (title + field + button, no blurb). */
  compact?: boolean;
  /** Compact in a narrow column (home hero): title above the field instead of beside it. */
  narrow?: boolean;
  /** Rendered instead for signed-in visitors (default: nothing). */
  fallback?: React.ReactNode;
}) {
  const { status } = useSession();
  const [email, setEmail] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'done' | 'error'>('idle');
  if (status !== 'unauthenticated') return status === 'authenticated' ? <>{fallback}</> : null;

  const copy =
    context === 'calls'
      ? {
          title: 'Get the best calls in your inbox',
          blurb: 'Pick the accounts you trust and myJunto sends one short brief a day: what they said, what changed, and how their calls have played out.',
        }
      : context === 'ticker'
      ? {
          title: `Get the $${subject} read by email`,
          blurb: `We'll send the current read on $${subject} now: trend phase, how tracked voices lean, and the most reliable voices on it. Sign in free to get it every morning.`,
        }
      : context === 'dispatch'
      ? {
          title: `Get ${label || 'this dispatch'} by email`,
          blurb: "We'll send the latest issue now, then the newest one each week. Sign in free to get every issue as it comes out.",
        }
      : context === 'pulse'
      ? {
          title: "Get today's market read by email",
          blurb: "We'll send it now: trend phase on SPY, QQQ, BTC, gold, bonds and oil, and how tracked voices lean. Sign in free to get a brief every morning.",
        }
      : {
          title: `Follow @${subject} without the noise`,
          blurb: `myJunto reads the accounts you pick and sends one short brief a day: what they said, what changed, and how their calls have played out.`,
        };

  function track() {
    try {
      fetch('/api/track', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: `/cta/${context}/${subject}`, referrer: window.location.pathname }),
        keepalive: true,
        credentials: 'same-origin',
      }).catch(() => {});
    } catch {
      // tracking is best-effort
    }
  }

  // A full login wall converts nobody, so analyst, ticker and pulse pages get a one-field email
  // capture first. The email lands in `waitlist` tagged with the page; ticker and pulse signups are
  // sent the current read once (api/waitlist). Google sign-in stays one link away.
  if (context === 'analyst' || context === 'ticker' || context === 'pulse' || context === 'dispatch') {
    async function submit(e: React.FormEvent) {
      e.preventDefault();
      setState('sending');
      try {
        const r = await fetch('/api/waitlist', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, source: context, subject }),
        });
        // "Already on the list" is a 400 but still a success from the visitor's point of view.
        const j = await r.json().catch(() => ({}));
        if (!r.ok && j.error !== 'Already on the list') throw new Error(j.error || 'failed');
        track();
        setState('done');
      } catch {
        setState('error');
      }
    }
    const gap = compact && !narrow ? 'mt-2 sm:mt-0' : compact ? 'mt-2' : 'mt-3';
    const body =
      state === 'done' ? (
        <p className={`${gap} text-sm text-bull`}>
          {context === 'analyst'
            ? <>You&rsquo;re on the list. We&rsquo;ll email you when your brief is ready.</>
            : <>Sent. Check your inbox for the {context === 'dispatch' ? 'latest issue' : 'read'} (and spam, just in case).</>}
        </p>
      ) : (
        <form onSubmit={submit} className={`${gap} flex flex-col gap-2 sm:flex-row`}>
          <input
            type="email"
            required
            inputMode="email"
            autoComplete="email"
            placeholder="you@email.com"
            aria-label="Email address"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="min-w-0 flex-1 rounded border border-brass/30 bg-ink px-3 py-2.5 text-base text-parchment placeholder:text-parchment/35 focus:border-brass focus:outline-none"
          />
          <button
            type="submit"
            disabled={state === 'sending'}
            className="shrink-0 rounded bg-brass px-4 py-2.5 text-sm font-semibold uppercase tracking-wide text-ink font-[var(--font-oswald)] disabled:opacity-60"
          >
            {state === 'sending' ? 'Sending…' : context === 'analyst' ? 'Email me the brief' : context === 'dispatch' ? 'Email me the latest' : 'Email me the read'}
          </button>
        </form>
      );
    if (compact) {
      return (
        <section className="mb-5 rounded-lg border border-brass/40 bg-brass/[0.06] px-4 py-3">
          <div className={narrow ? '' : 'sm:flex sm:items-center sm:gap-4'}>
            <p className={`text-sm font-semibold text-parchment ${narrow ? '' : 'sm:shrink-0'}`}>{copy.title}</p>
            <div className="sm:flex-1">{body}</div>
          </div>
          {state === 'error' && <p className="mt-2 text-xs text-bear">Something went wrong. Try again.</p>}
        </section>
      );
    }
    return (
      <section className="mb-8 rounded-lg border border-brass/40 bg-brass/[0.06] p-4">
        <h2 className="font-semibold text-parchment">{copy.title}</h2>
        <p className="text-sm text-parchment/65 mt-1">{copy.blurb}</p>
        {body}
        {state === 'error' && <p className="mt-2 text-xs text-bear">Something went wrong. Try again, or sign in below.</p>}
        <p className="text-[11px] text-parchment/45 mt-2">
          No card, no spam.{' '}
          <Link href="/login" onClick={track} className="text-brass underline">
            Or sign in with Google
          </Link>
        </p>
      </section>
    );
  }

  return (
    <section className="mb-8 rounded-lg border border-brass/40 bg-brass/[0.06] p-4 sm:flex sm:items-center sm:justify-between sm:gap-6">
      <div className="min-w-0">
        <h2 className="font-semibold text-parchment">{copy.title}</h2>
        <p className="text-sm text-parchment/65 mt-1">{copy.blurb}</p>
      </div>
      <div className="mt-3 sm:mt-0 shrink-0">
        <Link
          href="/login"
          onClick={track}
          className="inline-block bg-brass text-ink px-4 py-2 rounded text-sm font-semibold uppercase tracking-wide font-[var(--font-oswald)] whitespace-nowrap"
        >
          Start free &rarr;
        </Link>
        <p className="text-[11px] text-parchment/45 mt-1.5">Free credits to start. No card.</p>
      </div>
    </section>
  );
}
