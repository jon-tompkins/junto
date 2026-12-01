import { notFound } from 'next/navigation';
import Link from 'next/link';
import { isAdminSession } from '@/lib/admin';
import { TopNav } from '@/components/top-nav';
import generated from '@/lib/sitemap/generated.json';
import { REGISTRY, GROUP_ORDER, GROUP_BLURB, type Group, type Access } from '@/lib/sitemap/registry';
import { SitemapExplorer, type SitemapNode } from './explorer';

export const dynamic = 'force-dynamic';

const isShared = (s: string) => s.startsWith('(shared)');

export default async function SitemapPage() {
  if (!(await isAdminSession())) notFound();
  const g = generated as any;

  const nodes: SitemapNode[] = g.nodes.map((n: any) => {
    const meta = REGISTRY[n.route];
    return {
      route: n.route,
      title: meta?.title ?? n.route,
      purpose: meta?.purpose ?? 'Not yet described — add to src/lib/sitemap/registry.ts',
      group: (meta?.group ?? 'Redirect aliases') as Group,
      access: (meta?.access ?? 'public') as Access,
      linksTo: n.linksTo as string[],
      fromPages: (n.from as string[]).filter((f) => !isShared(f)),
      fromShared: (n.from as string[]).filter(isShared).map((f) => f.replace('(shared) ', '')),
      redirectsTo: n.redirectsTo as string | null,
    };
  });

  const nav: string[] = g.sharedLinks['components/top-nav.tsx'] || [];
  const orphans = nodes.filter((n) => n.access !== 'alias' && n.fromPages.length + n.fromShared.length === 0);
  const fragile = nodes.filter((n) => n.access !== 'alias' && n.fromPages.length + n.fromShared.length === 1);
  const staticPages = (g.publicHtml as string[]);
  const apiGroups = Object.entries(g.apiGroups as Record<string, number>).sort((a, b) => b[1] - a[1]);

  return (
    <main className="min-h-screen bg-ink text-parchment">
      <TopNav />
      <div className="max-w-6xl mx-auto px-6 py-10">
        <div className="flex items-center justify-between flex-wrap gap-3 mb-2">
          <h1 className="text-3xl font-bold font-[var(--font-oswald)] uppercase tracking-wide">Sitemap</h1>
          <Link href="/admin" className="text-xs text-parchment/50 hover:text-brass transition">← Admin</Link>
        </div>
        <p className="text-sm text-parchment/60 mb-8 max-w-3xl">
          Every page in myjunto and how they link to each other. The link graph is scanned from the source
          (<code>npm run sitemap</code> regenerates it); descriptions and access levels are curated in
          <code> src/lib/sitemap/registry.ts</code>. Access is a label, not enforced from here.
        </p>

        <SitemapExplorer
          nodes={nodes}
          groups={GROUP_ORDER.map((k) => ({ key: k, blurb: GROUP_BLURB[k] }))}
          nav={nav}
          orphans={orphans.map((n) => n.route)}
          fragile={fragile.map((n) => n.route)}
          staticPages={staticPages}
          apiGroups={apiGroups}
          cronCount={(g.crons as any[]).length}
        />
      </div>
    </main>
  );
}
