'use client';

import { TopNav } from '@/components/top-nav';
import { PulseDashboard } from '@/components/pulse/PulseDashboard';
import { SignupCTA } from '@/components/signup-cta';

export default function PulsePage() {
  return (
    <main className="skin-folio min-h-screen bg-ink text-parchment">
      <TopNav />
      <PulseDashboard compactHeader belowStats={<SignupCTA context="pulse" subject="market" compact />} />
      <div className="mx-auto max-w-3xl px-4 pb-10">
        <SignupCTA context="pulse" subject="market" />
      </div>
    </main>
  );
}
