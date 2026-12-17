import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTradingAccess } from '@/lib/trading/access';

export const metadata: Metadata = {
  title: 'Mandates',
  description: 'Your trading mandates, positions and trade history.',
  robots: { index: false },
};

// Server-side gate for the whole /trading section. Operator-or-admin only;
// everyone else gets bounced to /pricing where the Operator card lives.
export default async function TradingLayout({ children }: { children: React.ReactNode }) {
  const access = await getTradingAccess();
  if (!access) redirect('/pricing?upgrade=operator');
  return (
    <div className="skin-folio min-h-screen bg-ink text-parchment">
      {children}
      <footer className="max-w-6xl mx-auto px-4 sm:px-6 pb-10 pt-2 text-[11px] text-parchment/50 font-[var(--font-oswald)] uppercase tracking-wide flex flex-col items-start gap-1 sm:flex-row sm:items-center sm:gap-2">
        <span>Orders execute in your own broker account:</span>
        <span className="normal-case tracking-normal">
          <a
            href="https://alpaca.markets"
            target="_blank"
            rel="noopener noreferrer"
            className="text-brass hover:text-parchment underline-offset-2 hover:underline"
          >
            Alpaca
          </a>{' '}
          (stocks) or{' '}
          <a
            href="https://hyperliquid.xyz"
            target="_blank"
            rel="noopener noreferrer"
            className="text-brass hover:text-parchment underline-offset-2 hover:underline"
          >
            Hyperliquid
          </a>{' '}
          (perps).
        </span>
      </footer>
    </div>
  );
}
