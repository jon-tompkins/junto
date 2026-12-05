'use client';

import { useState, useRef, useEffect } from 'react';

interface TickerChatProps {
  ticker: string;
}

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  callsUsed?: number;
  creditsCharged?: number;
}

/** Ask myjunto about one ticker: answers from tracked analyst calls + daily technicals. */
const STARTERS = [
  'Who is still bullish on $T, and does the chart agree?',
  'What would flip the trend on $T?',
  'Is the sector a headwind or tailwind?',
  'Who has the best track record on $T?',
];

export function TickerChat({ ticker }: TickerChatProps) {
  const disabled = false;
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(true);
  const scrollRef = useRef<HTMLDivElement>(null);
  const lastMsgRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = scrollRef.current;
    const el = lastMsgRef.current;
    if (!container || !el) return;
    container.scrollTop += el.getBoundingClientRect().top - container.getBoundingClientRect().top;
  }, [messages]);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    void ask(input);
  }

  async function ask(raw: string) {
    const q = raw.trim();
    if (!q || loading) return;

    setInput('');
    setError(null);
    setMessages(prev => [...prev, { role: 'user', content: q }]);
    setLoading(true);

    try {
      const res = await fetch('/api/v2/ticker-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticker, question: q }),
      });

      const data = await res.json();

      if (!res.ok) {
        setError(data.error || 'Something went wrong');
        setLoading(false);
        return;
      }

      setMessages(prev => [...prev, {
        role: 'assistant',
        content: data.answer,
        callsUsed: data.callsUsed,
        creditsCharged: data.creditsCharged,
      }]);
    } catch {
      setError('Network error. Please try again.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="rounded-xl border border-[rgb(var(--t-brass) / 0.18)] bg-surface overflow-hidden">
      {/* Header */}
      <button
        type="button"
        onClick={() => setCollapsed(c => !c)}
        className="w-full px-4 py-3 border-b border-[rgb(var(--t-brass) / 0.12)] flex items-center justify-between text-left hover:bg-[rgb(var(--t-brass) / 0.04)] transition-colors"
      >
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-lg">💬</span>
          <h3 className="text-sm font-semibold text-parchment truncate">Ask myjunto about ${ticker}</h3>
        </div>
        <div className="flex items-center gap-3 shrink-0 ml-3">
          <span className="text-xs text-parchment/55 whitespace-nowrap"><span className="sm:hidden">10 cr</span><span className="hidden sm:inline">10 credits/query • Operator/Pro</span></span>
          <span className={`text-parchment/55 text-xs transition-transform ${collapsed ? '' : 'rotate-180'}`}>▾</span>
        </div>
      </button>

      {!collapsed && (
      <>
      {/* Messages */}
      <div ref={scrollRef} className="max-h-80 min-h-[8rem] overflow-y-auto p-4 space-y-3">
        {messages.length === 0 && (
          <div className="py-3 text-parchment/55 text-sm">
            <p className="mb-3 text-center text-xs">Answers from the analyst calls we track and the daily technicals. Tap one to ask:</p>
            <div className="flex flex-wrap justify-center gap-2">
              {STARTERS.map((q) => (
                <button
                  key={q}
                  type="button"
                  disabled={loading}
                  onClick={() => void ask(q.replace('$T', `$${ticker}`))}
                  className="rounded-full border border-brass/30 px-3 py-1 text-xs text-parchment/80 hover:border-brass/60 hover:text-parchment disabled:opacity-40 transition-colors"
                >
                  {q.replace('$T', `$${ticker}`)}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((msg, i) => (
          <div
            key={i}
            ref={i === messages.length - 1 ? lastMsgRef : undefined}
            className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
          >
            <div
              className={`max-w-[85%] rounded-lg px-3 py-2 text-sm leading-relaxed ${
                msg.role === 'user'
                  ? 'bg-[rgb(var(--t-brass) / 0.15)] text-parchment'
                  : 'bg-raised text-parchment/90'
              }`}
            >
              <div className="whitespace-pre-wrap">{msg.content}</div>
              {msg.role === 'assistant' && msg.creditsCharged && (
                <div className="mt-1 pt-1 border-t border-[rgb(var(--t-brass) / 0.08)] text-[10px] text-parchment/25 flex gap-3">
                  <span>{msg.callsUsed} analyst calls used</span>
                  <span>{msg.creditsCharged} credits</span>
                </div>
              )}
            </div>
          </div>
        ))}

        {loading && (
          <div className="flex justify-start">
            <div className="bg-raised rounded-lg px-4 py-3 text-sm text-parchment/55">
              Reading the tape and the analysts on ${ticker}…
            </div>
          </div>
        )}
      </div>

      {/* Error */}
      {error && (
        <div className="px-4 py-2 bg-red-900/20 border-t border-red-800/30 text-red-400 text-xs">
          {error}
        </div>
      )}

      {/* Disclaimer */}
      <div className="px-4 py-1.5 border-t border-[rgb(var(--t-brass) / 0.08)] text-[10px] text-parchment/20 text-center">
        AI-synthesized from tracked analyst calls and price data. Not financial advice. Always DYOR.
      </div>

      {/* Input */}
      <form onSubmit={handleSubmit} className="border-t border-[rgb(var(--t-brass) / 0.12)] flex">
        <input
          type="text"
          value={input}
          onChange={e => setInput(e.target.value)}
          placeholder={`Ask about $${ticker}…`}
          disabled={disabled || loading}
          maxLength={500}
          className="flex-1 bg-transparent px-4 py-3 text-sm text-parchment placeholder-parchment/25 outline-none disabled:opacity-40"
        />
        <button
          type="submit"
          disabled={disabled || loading || !input.trim()}
          className="px-4 text-brass hover:text-parchment transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
        >
          →
        </button>
      </form>
      </>
      )}
    </div>
  );
}
