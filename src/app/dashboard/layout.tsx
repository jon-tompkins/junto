import { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Today',
  description: 'Your daily brief, watchlist and junto in one place.',
  robots: { index: false, follow: false },
};

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return children;
}
