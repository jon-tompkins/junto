import { MetadataRoute } from 'next';
import { getSupabase } from '@/lib/db/client';
import { getPublicDeliveredRuns } from '@/lib/db/newsletter-runs';
import { BENCHMARKS } from '@/lib/technicals/universe';
import { buildSourcePages, buildTickerPages, buildDispatchPages } from '@/lib/seo/sitemap';

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const baseUrl = 'https://www.myjunto.xyz';

  const staticPages: MetadataRoute.Sitemap = [
    { url: baseUrl, lastModified: new Date(), changeFrequency: 'daily', priority: 1.0 },
    { url: `${baseUrl}/trade`, lastModified: new Date(), changeFrequency: 'weekly', priority: 0.8 },
    { url: `${baseUrl}/trade/top-traders`, lastModified: new Date(), changeFrequency: 'daily', priority: 0.8 },
    { url: `${baseUrl}/trade/book`, lastModified: new Date(), changeFrequency: 'weekly', priority: 0.6 },
    { url: `${baseUrl}/pulse`, lastModified: new Date(), changeFrequency: 'hourly', priority: 0.9 },
    { url: `${baseUrl}/sectors`, lastModified: new Date(), changeFrequency: 'daily', priority: 0.8 },
    ...BENCHMARKS.map((b) => ({
      url: `${baseUrl}/sectors/${b.ticker.toLowerCase()}`,
      lastModified: new Date(),
      changeFrequency: 'daily' as const,
      priority: 0.7,
    })),
    { url: `${baseUrl}/explore`, lastModified: new Date(), changeFrequency: 'daily', priority: 0.9 },
    { url: `${baseUrl}/juntos`, lastModified: new Date(), changeFrequency: 'daily', priority: 0.8 },
    { url: `${baseUrl}/leaderboard`, lastModified: new Date(), changeFrequency: 'daily', priority: 0.8 },
    { url: `${baseUrl}/sources`, lastModified: new Date(), changeFrequency: 'daily', priority: 0.8 },
    { url: `${baseUrl}/positions`, lastModified: new Date(), changeFrequency: 'daily', priority: 0.8 },
    { url: `${baseUrl}/top-calls`, lastModified: new Date(), changeFrequency: 'daily', priority: 0.7 },
    { url: `${baseUrl}/trades`, lastModified: new Date(), changeFrequency: 'daily', priority: 0.7 },
    // Sign-in-gated pages (/login, /create, /credits→/settings) stay out: they waste crawl budget.
    { url: `${baseUrl}/docs`, lastModified: new Date(), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${baseUrl}/docs/mcp`, lastModified: new Date(), changeFrequency: 'monthly', priority: 0.6 },
  ];

  let newsletterPages: MetadataRoute.Sitemap = [];
  let sourcePages: MetadataRoute.Sitemap = [];

  try {
    const supabase = getSupabase();

    const { data: newsletters } = await supabase
      .from('newsletters_v2')
      .select('id, updated_at')
      .eq('is_public', true)
      .order('subscriber_count', { ascending: false })
      .limit(100);

    newsletterPages = (newsletters || []).map((nl) => ({
      url: `${baseUrl}/newsletter/${nl.id}`,
      lastModified: nl.updated_at ? new Date(nl.updated_at) : new Date(),
      changeFrequency: 'daily' as const,
      priority: 0.8,
    }));
  } catch {
    // Don't fail sitemap generation if DB is unavailable
  }

  try {
    const supabase = getSupabase();

    // Per-analyst pages (/sources/[handle]). Only Twitter sources that are
    // active AND have a synthesized analyst profile — those pages have real,
    // indexable content (positions, stances, track record). This is the
    // programmatic-SEO surface: ~130 unique analyst pages on data we already
    // generate, none of which were previously in the sitemap.
    const { data: profiles } = await supabase
      .from('source_analyst_profiles')
      .select('sources!inner(handle_or_url, type, is_active)')
      .eq('sources.type', 'twitter')
      .eq('sources.is_active', true)
      .limit(1000);

    sourcePages = buildSourcePages(
      (profiles || []).map((row: any) => row.sources?.handle_or_url as string | undefined),
      baseUrl,
    );
  } catch {
    // Don't fail sitemap generation if DB is unavailable
  }

  let dispatchPages: MetadataRoute.Sitemap = [];
  let tickerPages: MetadataRoute.Sitemap = [];

  try {
    // Per-issue dispatch permalinks (public newsletters only) + the per-ticker
    // coverage pages they generate. One query feeds both surfaces.
    const runs = await getPublicDeliveredRuns(2000);

    dispatchPages = buildDispatchPages(runs, baseUrl);
    tickerPages = buildTickerPages(runs, baseUrl);
  } catch {
    // Don't fail sitemap generation if DB is unavailable
  }

  return [...staticPages, ...newsletterPages, ...sourcePages, ...dispatchPages, ...tickerPages];
}
