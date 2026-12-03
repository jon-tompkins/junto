'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSession } from 'next-auth/react';

export interface PageChatContext { days?: number; asset?: string; ticker?: string | null }
interface Msg { role: 'user' | 'assistant'; content: string }

export const PAGE_CHAT_EVENT = 'pagechat:ask';
/** Open the widget pre-seeded from anywhere on the page (e.g. a heatmap tile). */
export function askPageChat(detail: { question: string; ticker?: string }) {
  window.dispatchEvent(new CustomEvent(PAGE_CHAT_EVENT, { detail }));
}

/** Floating, page-aware help widget: docked panel on desktop, bottom sheet on phones. */
export function PageChatWidget({ page, context, suggestions, title = 'Ask about this page' }: {
  page: 'pulse';
  context: PageChatContext;
  suggestions: string[];
  title?: string;
}) {
  const { status } = useSession();
  const [open, setOpen] = useState(false);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const ctxRef = useRef(context);
  ctxRef.current = context;

  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }); }, [msgs, loading, open]);

  async function send(q: string, ticker?: string | null) {
    const question = q.trim();
    if (!question || loading) return;
    setInput('');
    setError(null);
    setMsgs((m) => [...m, { role: 'user', content: question }]);
    setLoading(true);
    try {
      const res = await fetch('/api/v2/page-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ page, question, context: { ...ctxRef.current, ticker: ticker ?? focus ?? undefined } }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) setError(data.error || 'Something went wrong');
      else setMsgs((m) => [...m, { role: 'assistant', content: data.answer }]);
    } catch {
      setError('Network error. Try again.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const onAsk = (e: Event) => {
      const d = (e as CustomEvent).detail as { question: string; ticker?: string };
      setOpen(true);
      if (d.ticker) setFocus(d.ticker);
      if (status === 'authenticated') send(d.question, d.ticker);
    };
    window.addEventListener(PAGE_CHAT_EVENT, onAsk);
    return () => window.removeEventListener(PAGE_CHAT_EVENT, onAsk);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, loading, focus]);

  const authed = status === 'authenticated';

  return (
    <>
      {!open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="fixed bottom-5 right-5 z-40 flex items-center gap-2 rounded-full px-4 py-3 text-sm font-medium shadow-lg transition hover:opacity-90"
          style={{ background: 'rgb(var(--t-parchment))', color: 'rgb(var(--t-ink))' }}
          aria-label={title}
        >
          <span aria-hidden>✦</span> Ask
        </button>
      )}
      {open && (
        <div
          className="fixed z-50 inset-x-0 bottom-0 sm:inset-x-auto sm:right-5 sm:bottom-5 sm:w-[380px] flex flex-col rounded-t-[22px] sm:rounded-[22px] shadow-2xl max-h-[78vh] sm:max-h-[560px]"
          style={{ background: 'rgb(var(--t-surface))', border: '1px solid rgb(var(--t-bd, var(--t-brass)))', color: 'rgb(var(--t-parchment))' }}
          role="dialog"
          aria-label={title}
        >
          <div className="flex items-center justify-between px-5 pt-4 pb-3" style={{ borderBottom: '1px solid rgb(var(--t-bd, var(--t-brass)))' }}>
            <div>
              <div className="text-lg leading-tight" style={{ fontFamily: 'var(--font-oswald)' }}>{title}</div>
              <div className="text-[11px] text-parchment/55">
                {context.days ? `${context.days}d` : ''}{context.asset ? ` · ${context.asset}` : ' · all assets'}{focus ? ` · $${focus}` : ''}
                {focus && <button type="button" className="ml-2 underline" onClick={() => setFocus(null)}>clear</button>}
              </div>
            </div>
            <button type="button" onClick={() => setOpen(false)} className="text-parchment/60 hover:text-parchment text-xl leading-none px-1" aria-label="Close">×</button>
          </div>

          <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3 min-h-[160px]">
            {msgs.length === 0 && (
              <div className="space-y-2">
                <p className="text-sm text-parchment/65">I can see what you&apos;re looking at. Try:</p>
                {suggestions.map((s) => (
                  <button
                    key={s}
                    type="button"
                    disabled={!authed}
                    onClick={() => send(s)}
                    className="block w-full text-left text-sm rounded-xl px-3 py-2 transition hover:opacity-80 disabled:opacity-50"
                    style={{ background: 'rgb(var(--t-raised))' }}
                  >
                    {s}
                  </button>
                ))}
              </div>
            )}
            {msgs.map((m, i) => (
              <div key={i} className={m.role === 'user' ? 'flex justify-end' : 'flex justify-start'}>
                <div
                  className="max-w-[90%] rounded-2xl px-3.5 py-2 text-sm leading-relaxed whitespace-pre-wrap"
                  style={m.role === 'user' ? { background: 'rgb(var(--t-parchment))', color: 'rgb(var(--t-ink))' } : { background: 'rgb(var(--t-raised))' }}
                >
                  {m.content}
                </div>
              </div>
            ))}
            {loading && <div className="text-sm text-parchment/55">Reading the page…</div>}
            {error && <div className="text-xs text-bear">{error}</div>}
            <div ref={endRef} />
          </div>

          {authed ? (
            <form onSubmit={(e) => { e.preventDefault(); send(input); }} className="flex items-center gap-2 px-4 py-3" style={{ borderTop: '1px solid rgb(var(--t-bd, var(--t-brass)))' }}>
              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                maxLength={400}
                placeholder="Ask anything about this page…"
                className="flex-1 bg-transparent text-sm outline-none placeholder:text-parchment/35"
                disabled={loading}
              />
              <button type="submit" disabled={loading || !input.trim()} className="rounded-full px-3 py-1.5 text-sm font-medium disabled:opacity-40" style={{ background: 'rgb(var(--t-parchment))', color: 'rgb(var(--t-ink))' }}>
                →
              </button>
            </form>
          ) : (
            <div className="px-5 py-3 text-sm text-parchment/70" style={{ borderTop: '1px solid rgb(var(--t-bd, var(--t-brass)))' }}>
              <Link href="/login?callbackUrl=/pulse" className="underline font-medium text-parchment">Sign in</Link> to ask questions about the data.
            </div>
          )}
          <div className="px-5 pb-3 text-[10px] text-parchment/35">1 credit per question · AI summary of tracked accounts, not financial advice.</div>
        </div>
      )}
    </>
  );
}
