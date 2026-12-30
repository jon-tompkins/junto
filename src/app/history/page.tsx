'use client';

import { useSession } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { TopNav } from '@/components/top-nav';

interface RunEntry {
  id: string;
  subject: string | null;
  content: string;
  generated_at: string;
  newsletter_id: string;
  newsletter_name?: string;
}

const PAGE = 20;

export default function HistoryPage() {
  const { data: session, status } = useSession();
  const router = useRouter();
  const [runs, setRuns] = useState<RunEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [shown, setShown] = useState(PAGE);

  useEffect(() => {
    if (status === 'unauthenticated') router.push('/login');
  }, [status, router]);

  useEffect(() => {
    if (session?.user) loadHistory();
  }, [session]);

  async function loadHistory() {
    try {
      // Get all subscribed newsletters, then fetch runs for each
      const subsRes = await fetch('/api/v2/dashboard/subscriptions');
      if (!subsRes.ok) return;
      const subsData = await subsRes.json();
      const subscriptions = subsData.subscriptions || [];

      // Also get created newsletters
      const createdRes = await fetch('/api/v2/dashboard/created');
      const createdData = createdRes.ok ? await createdRes.json() : { newsletters: [] };

      // Combine newsletter IDs
      const newsletterIds = new Set<string>();
      const nameMap: Record<string, string> = {};

      for (const sub of subscriptions) {
        newsletterIds.add(sub.newsletter.id);
        nameMap[sub.newsletter.id] = sub.newsletter.name;
      }
      for (const nl of createdData.newsletters || []) {
        newsletterIds.add(nl.id);
        nameMap[nl.id] = nl.name;
      }

      // Fetch runs for each newsletter
      const allRuns: RunEntry[] = [];
      await Promise.all(
        Array.from(newsletterIds).map(async (nlId) => {
          try {
            const res = await fetch(`/api/v2/newsletters/${nlId}/runs?limit=10`);
            if (res.ok) {
              const data = await res.json();
              for (const run of data.runs || []) {
                allRuns.push({
                  ...run,
                  newsletter_id: nlId,
                  newsletter_name: nameMap[nlId],
                });
              }
            }
          } catch {}
        })
      );

      // Sort by date descending
      allRuns.sort((a, b) => new Date(b.generated_at).getTime() - new Date(a.generated_at).getTime());
      setRuns(allRuns);
    } catch {} finally {
      setLoading(false);
    }
  }

  if (status === 'loading' || loading) {
    return (
      <main className="skin-folio min-h-screen bg-ink text-parchment flex items-center justify-center">
        <div className="animate-pulse text-parchment/60">Loading...</div>
      </main>
    );
  }

  return (
    <main className="skin-folio min-h-screen bg-ink text-parchment">
      <TopNav />

      <div className="container mx-auto px-4 py-8 max-w-4xl">
        <h1 className="text-3xl font-bold mb-2 font-[var(--font-oswald)] uppercase tracking-wide">Dispatch History</h1>
        <p className="text-parchment/60 mb-8">All generated issues from your subscriptions and dispatches.</p>

        {runs.length === 0 ? (
          <div className="text-center py-16 border border-dashed border-[rgb(var(--t-brass) / 0.28)] rounded">
            <p className="text-parchment/60 font-medium mb-2">No issues yet</p>
            <p className="text-parchment/60 text-sm">Issues will appear here once dispatches start generating.</p>
          </div>
        ) : (
          <div className="space-y-3">
            {runs.slice(0, shown).map((run) => (
              <div key={run.id} className="bg-surface border border-[rgb(var(--t-brass) / 0.28)] rounded overflow-hidden">
                <button
                  onClick={() => setExpandedId(expandedId === run.id ? null : run.id)}
                  className="w-full flex items-center justify-between p-5 hover:bg-raised transition text-left"
                >
                  <div className="min-w-0">
                    <div className="flex flex-col items-start gap-1 sm:flex-row sm:items-center sm:gap-3 mb-1">
                      <h3 className="font-semibold text-parchment line-clamp-2 sm:line-clamp-1 min-w-0">
                        {run.subject || 'Untitled issue'}
                      </h3>
                      {run.newsletter_name && (
                        <span className="text-xs px-2 py-0.5 rounded-sm bg-brass/15 text-brass border border-[rgb(var(--t-brass) / 0.3)] font-medium shrink-0">
                          {run.newsletter_name}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-parchment/45">
                      {new Date(run.generated_at).toLocaleDateString('en-US', {
                        weekday: 'short',
                        month: 'short',
                        day: 'numeric',
                        year: 'numeric',
                        hour: 'numeric',
                        minute: '2-digit',
                      })}
                    </p>
                  </div>
                  <svg
                    className={`w-5 h-5 text-parchment/60 transition-transform shrink-0 ml-4 ${expandedId === run.id ? 'rotate-180' : ''}`}
                    fill="none" viewBox="0 0 24 24" stroke="currentColor"
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                  </svg>
                </button>

                {expandedId === run.id && (
                  <div className="border-t border-[rgb(var(--t-brass) / 0.18)] p-6">
                    <div
                      className="prose prose-invert prose-sm max-w-none text-parchment/80 leading-relaxed"
                      dangerouslySetInnerHTML={{ __html: run.content }}
                    />
                  </div>
                )}
              </div>
            ))}
            {runs.length > shown && (
              <button
                onClick={() => setShown(shown + PAGE)}
                className="w-full py-3 text-sm text-brass border border-[rgb(var(--t-brass) / 0.28)] rounded hover:bg-raised transition"
              >
                Show {Math.min(PAGE, runs.length - shown)} more · {runs.length - shown} older
              </button>
            )}
          </div>
        )}
      </div>
    </main>
  );
}
