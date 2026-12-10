'use client';

import { useEffect, useState } from 'react';
import { ageLabel, FRESH_DAYS, splitByAge } from '@/lib/report-age';

// Ailmanack deep-dive reports for one ticker + a "Generate Report" (5 credits) button.
// Shared by /positions/[ticker] and /tickers/[ticker].
interface AilmanackReport {
  id: string;
  slug: string | null;
  title: string;
  ticker: string;
  summary: string | null;
  rating: string | null;
  type: string | null;
  date: string;
  report_price: number | null;
}

const RATING_COLORS: Record<string, string> = {
  'strong buy': 'text-bull border-bull/40 bg-bull/10',
  'buy': 'text-bull border-bull/30 bg-bull/5',
  'hold': 'text-parchment/60 border-[rgb(var(--t-brass) / 0.28)] bg-raised',
  'sell': 'text-bear border-bear/30 bg-bear/5',
  'strong sell': 'text-bear border-bear/40 bg-bear/10',
};

function ratingClass(r: string | null): string {
  const key = (r || '').toLowerCase().trim();
  return RATING_COLORS[key] || 'text-parchment/60 border-[rgb(var(--t-brass) / 0.28)] bg-raised';
}

export function ResearchReports({ ticker }: { ticker: string }) {
  const [reports, setReports] = useState<AilmanackReport[]>([]);
  const [base, setBase] = useState<string>('https://www.ailmanack.com');
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [genMessage, setGenMessage] = useState<string | null>(null);
  const [genError, setGenError] = useState<string | null>(null);
  const [showOld, setShowOld] = useState(false);

  function load() {
    return fetch(`/api/ailmanack/reports?ticker=${encodeURIComponent(ticker)}`)
      .then((r) => r.json())
      .then((d) => {
        setReports(d.reports || []);
        if (d.base) setBase(d.base);
      })
      .catch(() => setReports([]));
  }

  useEffect(() => {
    load().finally(() => setLoading(false));
  }, [ticker]);

  // While a generation is in flight, poll the reports list every 30s so the
  // new row appears as soon as Ailmanack's cron finishes.
  useEffect(() => {
    if (!generating) return;
    const initialCount = reports.length;
    const t = setInterval(async () => {
      await load();
      if (reports.length > initialCount) {
        setGenerating(false);
        setGenMessage('Report ready.');
      }
    }, 30_000);
    const stop = setTimeout(() => setGenerating(false), 15 * 60_000);
    return () => { clearInterval(t); clearTimeout(stop); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [generating]);

  async function handleGenerate() {
    if (generating) return;
    setGenError(null);
    setGenMessage(null);
    setGenerating(true);
    try {
      const res = await fetch('/api/research/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticker }),
      });
      const body = await res.json();
      if (!res.ok) {
        setGenerating(false);
        setGenError(res.status === 401 ? 'Sign in to request a report.' : body.error || 'Failed to queue report');
        return;
      }
      setGenMessage(body.message || 'Report queued.');
    } catch {
      setGenerating(false);
      setGenError('Network error');
    }
  }

  // Only last-30-day reports show by default; older ones collapse behind a toggle and carry an
  // age label, so a months-old deep dive doesn't headline the page.
  const { fresh, old } = splitByAge(reports);
  const shown = showOld ? reports : fresh;
  const isOld = (r: AilmanackReport) => old.includes(r);
  const latestOld = old.length ? new Date(Math.max(...old.map((r) => Date.parse(r.date) || 0))) : null;
  const dateCell = (r: AilmanackReport) => (
    <>
      {new Date(r.date).toLocaleDateString()}
      {isOld(r) && <span className="ml-1.5 text-[10px] text-parchment/40">({ageLabel(r.date)})</span>}
    </>
  );

  const reportPath = (r: AilmanackReport) => `${base}/research/${r.slug || r.id}`;

  return (
    <section className="mb-8">
      <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
        <h2 className="text-xs font-semibold text-parchment/60 uppercase tracking-wide font-[var(--font-oswald)]">
          Research Reports
        </h2>
        <button
          onClick={handleGenerate}
          disabled={generating}
          className="inline-flex items-center gap-2 text-xs px-3 py-1.5 rounded border border-brass text-brass hover:bg-brass hover:text-ink disabled:opacity-50 disabled:cursor-wait transition font-[var(--font-oswald)] uppercase tracking-wide"
        >
          {generating ? 'Generating…' : '+ Generate Report'}
          {!generating && <span className="text-[10px] opacity-70 font-mono">5 credits</span>}
        </button>
      </div>

      {(genMessage || genError) && (
        <p className={`text-xs mb-3 ${genError ? 'text-bear' : 'text-parchment/60'}`}>
          {genError || genMessage}
        </p>
      )}

      {loading ? (
        <div className="h-16 bg-surface rounded animate-pulse" />
      ) : reports.length === 0 ? (
        <div className="bg-surface border border-[rgb(var(--t-brass) / 0.18)] rounded p-4 text-sm text-parchment/60">
          No public research reports for {ticker} yet. Generate one on{' '}
          <a href={base} target="_blank" rel="noopener" className="text-brass hover:underline">
            Ailmanack
          </a>.
        </div>
      ) : (
        <>
        {old.length > 0 && (
          <div className={`flex items-center justify-between gap-2 text-xs text-parchment/50 ${shown.length ? 'mb-2' : 'bg-surface border border-[rgb(var(--t-brass) / 0.18)] rounded px-4 py-3'}`}>
            <span>
              {fresh.length === 0 ? `No reports in the last ${FRESH_DAYS} days. ` : ''}
              {old.length} older report{old.length === 1 ? '' : 's'}
              {latestOld && !Number.isNaN(latestOld.getTime()) && latestOld.getTime() > 0
                ? ` (latest ${latestOld.toLocaleDateString(undefined, { month: 'short', year: 'numeric' })})`
                : ''}
            </span>
            <button onClick={() => setShowOld((v) => !v)} className="text-brass hover:underline whitespace-nowrap">
              {showOld ? 'Hide older' : 'Show'}
            </button>
          </div>
        )}
        {shown.length > 0 && (<>
        {/* Phones: tappable cards (the table pushed Title + View off-screen) */}
        <ul className="sm:hidden bg-surface border border-[rgb(var(--t-brass) / 0.28)] rounded divide-y divide-[rgb(var(--t-brass) / 0.1)]">
          {shown.map((r) => (
            <li key={r.id}>
              <a href={reportPath(r)} target="_blank" rel="noopener" className="block px-4 py-3 hover:bg-raised transition">
                <div className="flex items-center gap-2 font-mono text-xs">
                  <span className="text-parchment/60">{dateCell(r)}</span>
                  {r.report_price != null && (
                    <span className="text-parchment/80">${r.report_price.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                  )}
                  {r.rating && (
                    <span className={`text-[10px] uppercase font-semibold px-2 py-0.5 rounded-sm border ${ratingClass(r.rating)}`}>
                      {r.rating}
                    </span>
                  )}
                  <span className="ml-auto text-brass whitespace-nowrap">View →</span>
                </div>
                <div className="mt-1 text-sm text-parchment/80 leading-snug">{r.title}</div>
              </a>
            </li>
          ))}
        </ul>
        <div className="hidden sm:block bg-surface border border-[rgb(var(--t-brass) / 0.28)] rounded overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm">
            <thead>
              <tr className="border-b border-[rgb(var(--t-brass) / 0.28)] text-[10px] uppercase tracking-wider text-parchment/45 font-[var(--font-oswald)]">
                <th className="py-2 px-4 text-left">Date</th>
                <th className="py-2 px-4 text-right">Price</th>
                <th className="py-2 px-4 text-left">Trade</th>
                <th className="py-2 px-4 text-left">Title</th>
                <th className="py-2 px-4 text-right" />
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id} className="border-b border-[rgb(var(--t-brass) / 0.1)] last:border-0 hover:bg-raised transition">
                  <td className="py-2 px-4 font-mono text-xs text-parchment/60 whitespace-nowrap">
                    {dateCell(r)}
                  </td>
                  <td className="py-2 px-4 font-mono text-xs text-right whitespace-nowrap">
                    {r.report_price != null ? (
                      <span className="text-parchment/80">${r.report_price.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                    ) : (
                      <span className="text-parchment/45">—</span>
                    )}
                  </td>
                  <td className="py-2 px-4">
                    {r.rating ? (
                      <span className={`text-[10px] uppercase font-semibold px-2 py-0.5 rounded-sm border ${ratingClass(r.rating)}`}>
                        {r.rating}
                      </span>
                    ) : (
                      <span className="text-xs text-parchment/45">—</span>
                    )}
                  </td>
                  <td className="py-2 px-4 text-parchment/80 truncate max-w-[280px]">
                    {r.title}
                  </td>
                  <td className="py-2 px-4 text-right">
                    <a
                      href={reportPath(r)}
                      target="_blank"
                      rel="noopener"
                      className="text-xs text-brass hover:underline whitespace-nowrap"
                    >
                      View →
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>)}
        </>
      )}
    </section>
  );
}
