import { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Baskets — Weighted Long/Short Baskets',
  description: 'Build a weighted basket of longs and shorts, then trade it from The Book like any single market.',
  alternates: { canonical: '/trade/basket' },
  robots: { index: false },
};

export default function BasketLayout({ children }: { children: React.ReactNode }) {
  return children;
}
