import Link from 'next/link';
import type { Metadata } from 'next';
import { TopNav } from '@/components/top-nav';

const ENDPOINT = 'https://www.myjunto.xyz/api/mcp';
const DESC =
  'Connect Claude, ChatGPT or Cursor to myjunto: trend phases, crowd lean and smart-money stances for ~1,600 stocks, ETFs and crypto. Free, no API key.';

export const metadata: Metadata = {
  title: 'MCP server — MyJunto',
  description: DESC,
  alternates: { canonical: 'https://www.myjunto.xyz/docs/mcp' },
  openGraph: { title: 'myjunto MCP server', description: DESC, url: 'https://www.myjunto.xyz/docs/mcp', type: 'article' },
  twitter: { card: 'summary_large_image', title: 'myjunto MCP server', description: DESC },
};

const TOOLS: { name: string; what: string }[] = [
  { name: 'get_market', what: 'SPY, QQQ, IWM, BTC, gold, bonds, dollar and oil: trend phase, the week’s biggest phase turns, and how tracked voices lean on each.' },
  { name: 'get_ticker', what: 'One name in full: trend phase and since when, price vs 50/200-day averages, sector and industry phase, crowd lean, and every voice with a live stance plus their track record. Includes unscored retweet supporters, separate from the voice list.' },
  { name: 'screen_tickers', what: 'Filter everything by phase, sector/industry ETF phase, crowd lean, sector, smart-money interest or recent phase turns. Sorted, ranked list back.' },
  { name: 'get_source', what: 'One tracked X account: summary, hit rate, alpha vs SPY/BTC, smart-money status and all live positions, plus unscored retweet supports.' },
  { name: 'list_lenses', what: 'Curated and auto-ranked voice sets (e.g. sector Smart Money juntos), the Hyperliquid top-trader engine, and saved screens.' },
  { name: 'get_lens_signals', what: 'What a lens is saying right now: recent calls with return since, trend phase and the caller’s record.' },
];

const PROMPTS = [
  'What is the market doing from 50,000 feet this week?',
  'Which semiconductor names just turned to breaking out while SMH is running?',
  'Who are the smart-money voices on NVDA and what are they saying?',
  'Show me names the crowd is bullish on that are rolling over.',
];

export default function McpDocsPage() {
  return (
    <div className="min-h-screen bg-ink text-parchment">
      <TopNav />

      <main className="container mx-auto px-4 py-12 max-w-3xl">
        <div className="mb-10">
          <Link href="/docs" className="text-xs text-brass hover:underline">← Docs</Link>
          <h1 className="text-4xl font-bold mt-2 font-[var(--font-oswald)] uppercase tracking-wide">
            <span className="text-brass">#</span> MCP server
          </h1>
          <p className="text-parchment/60 mt-3 max-w-2xl">
            Plug myjunto into your AI assistant and ask about any ticker in plain English. Trend
            phases, crowd lean and scored analyst stances for ~1,600 stocks, ETFs and crypto.
            Free while in beta, no key or sign-up.
          </p>
        </div>

        <Section title="Server URL">
          <Code>{ENDPOINT}</Code>
          <p>Remote MCP over Streamable HTTP. No auth header needed.</p>
        </Section>

        <Section title="Connect">
          <Client name="Claude (web & desktop)">
            <p>Settings → Connectors → <strong>Add custom connector</strong>. Name it myjunto and paste the server URL.</p>
          </Client>
          <Client name="Claude Code">
            <Code>{`claude mcp add --transport http myjunto ${ENDPOINT}`}</Code>
          </Client>
          <Client name="Cursor">
            <p>Add to <Mono>~/.cursor/mcp.json</Mono> (or the project&apos;s <Mono>.cursor/mcp.json</Mono>):</p>
            <Code>{`{
  "mcpServers": {
    "myjunto": { "url": "${ENDPOINT}" }
  }
}`}</Code>
          </Client>
          <Client name="ChatGPT">
            <p>With developer mode on, create a connector and paste the server URL. Choose no authentication.</p>
          </Client>
        </Section>

        <Section title="Tools">
          <ul className="space-y-3">
            {TOOLS.map((t) => (
              <li key={t.name} className="flex flex-col sm:flex-row sm:gap-3">
                <span className="shrink-0 sm:w-40"><Mono>{t.name}</Mono></span>
                <span className="text-parchment/75 mt-1 sm:mt-0">{t.what}</span>
              </li>
            ))}
          </ul>
        </Section>

        <Section title="Try asking">
          <ul className="space-y-2">
            {PROMPTS.map((p) => (
              <li key={p} className="border-l-2 border-brass/60 pl-3 text-parchment/85">“{p}”</li>
            ))}
          </ul>
        </Section>

        <Section title="Good to know">
          <ul className="space-y-2 list-disc list-inside text-parchment/80">
            <li>Phases are computed daily from price alone: breaking out, running, topping, crabbing, rolling over, dropping, bottoming.</li>
            <li>Crowd lean needs at least 3 tracked voices. News and wire accounts are excluded from the count.</li>
            <li>&ldquo;Smart money&rdquo; means a voice passed a long-horizon, benchmark-beating track-record test. See the <Link href="/leaderboard" className="text-brass hover:underline">leaderboard</Link>.</li>
            <li>Stances are opinions people posted, not advice.</li>
          </ul>
          <p className="pt-2">
            Want raw JSON instead? See the <Link href="/docs/api" className="text-brass hover:underline">REST API</Link>.
          </p>
        </Section>
      </main>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mb-12">
      <h2 className="text-xl font-bold mb-4 font-[var(--font-oswald)] uppercase tracking-wide">
        <span className="text-brass">#</span> {title}
      </h2>
      <div className="space-y-3 text-parchment/80 leading-relaxed text-sm">{children}</div>
    </section>
  );
}

function Client({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <div className="pb-4 mb-4 border-b border-[rgb(var(--t-brass) / 0.18)] last:border-b-0 space-y-2">
      <div className="text-xs uppercase tracking-wider text-brass font-[var(--font-oswald)]">{name}</div>
      {children}
    </div>
  );
}

function Code({ children }: { children: React.ReactNode }) {
  return (
    <pre className="bg-surface border border-[rgb(var(--t-brass) / 0.28)] rounded p-3 text-xs font-mono overflow-x-auto text-parchment/85">
      {children}
    </pre>
  );
}

function Mono({ children }: { children: React.ReactNode }) {
  return <span className="font-mono text-xs px-1.5 py-0.5 bg-surface rounded text-brass break-all">{children}</span>;
}
