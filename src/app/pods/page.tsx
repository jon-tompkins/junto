import { Metadata } from 'next';
import Link from 'next/link';
import { TopNav } from '@/components/top-nav';
import { PodsExplorer } from '@/components/pods/pods-explorer';
import { PodAvatar } from '@/components/pods/avatar';
import { PODS, podColor, podSummary, signed, TIER_LABEL } from '@/lib/pods';
import { getSupabase } from '@/lib/db/client';
import { TapeRows } from '@/components/technicals/group-tape';
import { homeEtfs, LIVE_DAYS, readGroup, type TapeRead } from '@/lib/technicals/group-tape';
import { DYNAMIC_GROUPS, getDynamicGroupTape } from '@/lib/technicals/group-tape-load';

export const revalidate = 3600;

/** Each pod junto has one public daily dispatch (scripts/intel/pod_juntos.py); map junto id -> dispatch id. */
async function podDispatches(juntoIds: string[]): Promise<Record<string, string>> {
  if (!juntoIds.length) return {};
  try {
    const { data } = await getSupabase()
      .from('newsletters_v2')
      .select('id, junto_id')
      .in('junto_id', juntoIds)
      .eq('is_personal', false);
    return Object.fromEntries((data ?? []).map((r) => [r.junto_id as string, r.id as string]));
  } catch {
    return {};
  }
}

/** Per dynamic junto: its home sectors, then the sector most members are fighting or trading. */
async function groupTapes(): Promise<Record<string, TapeRead[]>> {
  try {
    const data = await getDynamicGroupTape();
    return Object.fromEntries(
      DYNAMIC_GROUPS.map((g) => [
        g.juntoId,
        readGroup(data.calls[g.juntoId] ?? [], data.tech, homeEtfs(g.label)).filter((r) => r.lean).slice(0, 3),
      ]),
    );
  } catch {
    return {};
  }
}

const SMART_MONEY = DYNAMIC_GROUPS.filter((g) => g.kind === 'sector');

export const metadata: Metadata = {
  title: 'Pods: who has been right, and who they talk to',
  description:
    'Tracked analysts ranked on how their calls actually played out over one to six months, grouped into pods by who they reply to, quote and mention.',
  alternates: { canonical: 'https://www.myjunto.xyz/pods' },
};

const H2 = 'text-[11px] uppercase tracking-wide text-brass/70 font-[var(--font-oswald)] mb-2';

export default async function PodsPage() {
  const pods = podSummary();
  const [dispatchOf, tapes] = await Promise.all([podDispatches(DYNAMIC_GROUPS.map((g) => g.juntoId)), groupTapes()]);
  const ranked = PODS.nodes
    .filter((n) => n.kind === 'tracked' && n.tier && n.tier !== 'other')
    // silent analysts (no tweets in silentDays+) sink below active ones until they drop off
    .sort((a, b) => Number(!!a.quiet) - Number(!!b.quiet) || (b.score ?? 0) - (a.score ?? 0));
  const rest = PODS.nodes
    .filter((n) => n.kind === 'tracked' && n.tier === 'other')
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  const podOf = (c: number) => PODS.clusters[String(c)];

  return (
    <div className="skin-folio min-h-screen bg-ink text-parchment">
      <TopNav />
      <main className="max-w-6xl mx-auto px-5 py-8">
        <h1 className="text-2xl md:text-3xl font-semibold mb-1">Pods</h1>
        <p className="text-sm text-parchment/60 mb-1 max-w-3xl">
          Who has actually been right over one to six months, and who they talk to. Each analyst is scored on how their calls played out
          against the benchmark. Pods are grouped by who they reply to, quote and mention.
        </p>
        <p className="text-[11px] text-parchment/45 mb-6 font-mono">
          Work in progress · snapshot {PODS.generated} · {ranked.length} right or promising out of {ranked.length + rest.length} scored · {PODS.nodes.length} accounts on the map
        </p>

        <PodsExplorer data={PODS} />

        <section className="mt-10">
          <h2 className={H2}>The pods</h2>
          <p className="text-[12px] text-parchment/55 mb-3 max-w-3xl">
            Under each pod: the sectors its members are trading, where that sector&apos;s chart is, and which way they lean (bulls–bears, one vote per account).{' '}
            <Link href="/sectors" className="text-brass hover:underline">All sectors →</Link>
          </p>
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {pods.map((p) => (
              <div key={p.id} className="min-w-0 rounded-lg border border-[rgb(var(--t-brass)/0.18)] bg-surface p-3">
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span className="flex items-center gap-2 font-medium">
                    <span className="w-2.5 h-2.5 rounded-full" style={{ background: podColor(p.id) }} />
                    {p.juntoId ? (
                      <Link href={`/junto/${p.juntoId}`} className="hover:text-brass">{p.label}</Link>
                    ) : (
                      p.label
                    )}
                  </span>
                  <span className="text-[10px] font-mono text-parchment/45">{p.members.length} accounts</span>
                </div>
                <div className="flex -space-x-2 mb-2">
                  {p.members.slice(0, 12).map((m) => (
                    <PodAvatar key={m.id} handle={m.id} src={m.avatar} size={26} ring="#14130f" />
                  ))}
                  {p.members.length > 12 && (
                    <span className="w-[26px] h-[26px] rounded-full bg-raised text-[10px] font-mono text-parchment/60 inline-flex items-center justify-center ring-2 ring-[#14130f]">
                      +{p.members.length - 12}
                    </span>
                  )}
                </div>
                {p.stars.length > 0 ? (
                  <div className="text-[12px] mb-1.5">
                    {p.stars.map((s) => (
                      <Link key={s.id} href={`/sources/${s.id}`} className="inline-flex items-center gap-1 mr-2.5 font-mono hover:text-brass">
                        @{s.id}
                        <span className={`text-[10px] ${s.tier === 'right' ? 'text-bull' : 'text-parchment/50'}`}>{TIER_LABEL[s.tier!].toLowerCase()}</span>
                      </Link>
                    ))}
                  </div>
                ) : (
                  <div className="text-[12px] text-parchment/45 mb-1.5">No one here has passed the bar yet.</div>
                )}
                <div className="text-[11px] font-mono text-parchment/50 truncate">{p.tickers.join(' · ')}</div>
                {p.juntoId && (tapes[p.juntoId]?.length ?? 0) > 0 && (
                  <div className="mt-2 border-t border-[rgb(var(--t-brass)/0.1)]">
                    <TapeRows reads={tapes[p.juntoId]} />
                  </div>
                )}
                {p.juntoId && (
                  <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px]">
                    {dispatchOf[p.juntoId] && (
                      <Link href={`/newsletter/${dispatchOf[p.juntoId]}`} className="text-brass hover:underline">
                        Daily dispatch →
                      </Link>
                    )}
                    <Link href={`/junto/${p.juntoId}`} className="text-parchment/60 hover:text-brass hover:underline">
                      Members &amp; positions →
                    </Link>
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>

        <section className="mt-10">
          <h2 className={H2}>Sector smart money</h2>
          <p className="text-[12px] text-parchment/55 mb-3 max-w-3xl">
            The accounts with the best record inside one sector, re-picked every Sunday, read against that sector&apos;s chart.
          </p>
          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {SMART_MONEY.map((g) => (
              <div key={g.juntoId} className="min-w-0 rounded-lg border border-[rgb(var(--t-brass)/0.18)] bg-surface p-3">
                <Link href={`/junto/${g.juntoId}`} className="font-medium hover:text-brass">{g.label}</Link>
                <div className="mt-1.5">
                  {tapes[g.juntoId]?.length ? <TapeRows reads={tapes[g.juntoId]} /> : <p className="text-[12px] text-parchment/45">No live calls right now.</p>}
                </div>
                {dispatchOf[g.juntoId] && (
                  <Link href={`/newsletter/${dispatchOf[g.juntoId]}`} className="mt-2 inline-block text-[12px] text-brass hover:underline">
                    Daily dispatch →
                  </Link>
                )}
              </div>
            ))}
          </div>
        </section>

        <section className="mt-10">
          <h2 className={H2}>Ranking</h2>
          <div className="rounded-lg border border-[rgb(var(--t-brass)/0.18)] overflow-x-auto">
            <table className="w-full text-[12px]">
              <thead className="text-[10px] uppercase tracking-wide text-parchment/45 bg-surface">
                <tr>
                  <th className="text-left px-2 sm:px-3 py-2">#</th>
                  <th className="text-left px-2 sm:px-3 py-2">Analyst</th>
                  <th className="text-left px-2 sm:px-3 py-2 hidden md:table-cell">Pod</th>
                  <th className="text-right px-2 sm:px-3 py-2">Calls</th>
                  <th className="text-right px-2 sm:px-3 py-2">Avg alpha</th>
                  <th className="text-right px-2 sm:px-3 py-2 hidden sm:table-cell">Hit</th>
                  <th className="text-right px-2 sm:px-3 py-2">PF</th>
                  <th className="text-right px-2 sm:px-3 py-2 hidden sm:table-cell">Ex-best PF</th>
                  <th className="text-left px-2 sm:px-3 py-2 hidden lg:table-cell">Names</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[rgb(var(--t-brass)/0.1)] font-mono">
                {ranked.map((n, i) => (
                  <tr key={n.id} className="hover:bg-surface/60">
                    <td className="px-2 sm:px-3 py-2 text-parchment/45">{i + 1}</td>
                    <td className="px-2 sm:px-3 py-2">
                      <Link href={`/sources/${n.id}`} className="flex items-center gap-2 hover:text-brass">
                        <PodAvatar handle={n.id} src={n.avatar} size={24} ring={podColor(n.c)} />
                        <span className="min-w-0 flex flex-col sm:flex-row sm:items-center sm:gap-2">
                          <span className="truncate max-w-[9.5rem] sm:max-w-none">@{n.id}</span>
                          <span className="flex gap-2 leading-tight">
                            <span className={`text-[10px] ${n.tier === 'right' ? 'text-bull' : 'text-parchment/45'}`}>{TIER_LABEL[n.tier!].toLowerCase()}</span>
                            {n.quiet && <span className="text-[10px] text-parchment/40" title={`No new tweets since ${n.lastTweet}`}>silent</span>}
                          </span>
                        </span>
                      </Link>
                    </td>
                    <td className="px-2 sm:px-3 py-2 hidden md:table-cell text-parchment/60 font-sans">{podOf(n.c)}</td>
                    <td className="px-2 sm:px-3 py-2 text-right whitespace-nowrap">{n.n}{n.nOpen ? <span className="text-parchment/40"> ({n.nOpen}o)</span> : null}</td>
                    <td className={`px-2 sm:px-3 py-2 text-right ${(n.alpha ?? 0) >= 0 ? 'text-bull' : 'text-bear'}`}>{signed(n.alpha)}</td>
                    <td className="px-2 sm:px-3 py-2 text-right hidden sm:table-cell">{Math.round((n.hit ?? 0) * 100)}%</td>
                    <td className="px-2 sm:px-3 py-2 text-right">{n.pf?.toFixed(2)}</td>
                    <td className="px-2 sm:px-3 py-2 text-right hidden sm:table-cell">{n.pfx?.toFixed(2)}</td>
                    <td className="px-2 sm:px-3 py-2 hidden lg:table-cell text-parchment/55">{n.top?.slice(0, 4).join(' ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <details className="mt-3">
            <summary className="text-[12px] text-parchment/55 cursor-pointer hover:text-parchment">Everyone else we scored ({rest.length})</summary>
            <ul className="mt-2 grid sm:grid-cols-2 lg:grid-cols-3 gap-x-6 text-[12px] font-mono">
              {rest.map((n) => (
                <li key={n.id} className="flex items-center justify-between py-1 border-b border-[rgb(var(--t-brass)/0.08)]">
                  <Link href={`/sources/${n.id}`} className="flex items-center gap-2 hover:text-brass min-w-0">
                    <PodAvatar handle={n.id} src={n.avatar} size={18} />
                    <span className="truncate">@{n.id}</span>
                  </Link>
                  <span className={(n.alpha ?? 0) >= 0 ? 'text-bull/80' : 'text-bear/80'}>{signed(n.alpha)} <span className="text-parchment/40">n{n.n}</span></span>
                </li>
              ))}
            </ul>
          </details>
        </section>

        <section className="mt-10 mb-6 max-w-3xl text-[12px] text-parchment/60 space-y-2">
          <h2 className={H2}>How this works</h2>
          <p>
            <strong className="text-parchment/80">Scoring.</strong> Each call is measured against SPY (or BTC for crypto) from the close on the day it was made. Only calls held
            between one and six months count. Closed calls count in full; calls still open count at half weight, marked to the latest close. Each call is capped at ±75% so a
            single moonshot can&apos;t carry a record. Small samples are shrunk toward zero.
          </p>
          <p>
            <strong className="text-parchment/80">The bar.</strong> &ldquo;Right&rdquo; means positive alpha, a profit factor of at least 1.5, still at least 1.1 after removing the best call,
            and green in at least half the months they were active. &ldquo;Promising&rdquo; means positive with a profit factor of at least 1.2. Reporter and news accounts are excluded.
          </p>
          <p>
            <strong className="text-parchment/80">Pods.</strong> Pods come from who replies to, quotes and mentions whom, plus who talks to the same people. Accounts with a dashed ring
            aren&apos;t tracked yet. Several pod members talk to them, so they&apos;re next in line: each week we start tracking up to ten of them.
            Every pod has its own junto with the full feed and positions for its members, and a daily dispatch on what the pod agrees on, argues about and changed.
          </p>
          <p>
            <strong className="text-parchment/80">Versus the trend.</strong> Each live call is filed under the sector or industry ETF that name trades with. A pod leans bullish or
            bearish when its accounts, one vote each, tilt that way on calls restated in the last {LIVE_DAYS} days. &ldquo;Fighting the trend&rdquo; means that lean
            runs against the ETF&apos;s own price trend.
          </p>
          <p>
            <strong className="text-parchment/80">Freshness.</strong> Scores are refreshed weekly. Anyone with no tweets for {PODS.silentDays} days is
            marked silent, and after {PODS.dropDays} days they come off the page.
          </p>
          <p className="text-parchment/45">
            This is still being tuned. Expect the bar, the pods and the list to shift as more calls close.
          </p>
        </section>
      </main>
    </div>
  );
}
