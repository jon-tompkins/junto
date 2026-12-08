import { Metadata } from 'next';

const title = 'The Book — Hyperliquid Portfolio Viewer';
const description = 'Paste any Hyperliquid wallet address to see its book at a glance: long, short, net and gross exposure, every open perp position sized by notional. Read-only, nothing is signed.';

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: '/trade/book' },
  openGraph: { title: `${title} | MyJunto`, description, type: 'website', url: 'https://www.myjunto.xyz/trade/book', images: ['/opengraph-image'] },
  twitter: { card: 'summary_large_image', title: `${title} | MyJunto`, description, images: ['/opengraph-image'] },
};

export default function BookLayout({ children }: { children: React.ReactNode }) {
  return children;
}
