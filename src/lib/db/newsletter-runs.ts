import { tickerMatchPatterns } from '@/lib/instruments';
import { getSupabase } from './client';
import { extractTickers } from '@/lib/utils/tickers';
import type { NewsletterRun, NewsletterRunStatus } from '@/types';

const supabase = () => getSupabase();

export async function storeRun(run: {
  newsletter_id: string;
  content?: string | null;
  subject?: string;
  model_used?: string;
  tokens_used?: { input_tokens?: number; output_tokens?: number };
  metadata?: Record<string, unknown>;
  status?: NewsletterRunStatus;
  error_message?: string;
}): Promise<NewsletterRun> {
  const { data, error } = await supabase()
    .from('newsletter_runs')
    .insert({
      newsletter_id: run.newsletter_id,
      content: run.content ?? null,
      subject: run.subject || null,
      tickers: extractTickers(run.content),
      model_used: run.model_used || null,
      tokens_used: run.tokens_used || {},
      metadata: run.metadata || {},
      status: run.status || 'delivered',
      error_message: run.error_message || null,
    })
    .select()
    .single();

  if (error) throw error;
  return data;
}

// Record a skipped or failed generation attempt without content.
export async function storeSkippedRun(
  newsletterId: string,
  status: Extract<NewsletterRunStatus, 'skipped' | 'error'>,
  errorMessage: string,
  metadata?: Record<string, unknown>,
  options?: { dispatchDate?: string },
): Promise<void> {
  const { error } = await supabase()
    .from('newsletter_runs')
    .insert({
      newsletter_id: newsletterId,
      content: null,
      status,
      error_message: errorMessage,
      metadata: metadata || {},
      ...(options?.dispatchDate ? { dispatch_date: options.dispatchDate } : {}),
    });

  if (error) console.error('[newsletter-runs] Failed to store skipped run:', error);
}

export async function updateRunStatus(
  runId: string,
  status: NewsletterRunStatus,
  errorMessage?: string,
): Promise<void> {
  const { error } = await supabase()
    .from('newsletter_runs')
    .update({ status, error_message: errorMessage || null })
    .eq('id', runId);

  if (error) console.error('[newsletter-runs] Failed to update run status:', error);
}

export async function getLatestRun(newsletterId: string): Promise<NewsletterRun | null> {
  const { data, error } = await supabase()
    .from('newsletter_runs')
    .select('*')
    .eq('newsletter_id', newsletterId)
    .order('generated_at', { ascending: false })
    .limit(1)
    .single();

  if (error && error.code !== 'PGRST116') throw error;
  return data;
}

export async function getRunsByNewsletter(
  newsletterId: string,
  limit: number = 20,
  offset: number = 0,
): Promise<NewsletterRun[]> {
  const { data, error } = await supabase()
    .from('newsletter_runs')
    .select('*')
    .eq('newsletter_id', newsletterId)
    .order('generated_at', { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) throw error;
  return data || [];
}

export async function getRunById(id: string): Promise<NewsletterRun | null> {
  const { data, error } = await supabase()
    .from('newsletter_runs')
    .select('*')
    .eq('id', id)
    .single();

  if (error && error.code !== 'PGRST116') throw error;
  return data;
}

// Returns the last N delivered runs for a newsletter — used as anti-repeat context
// when generating the next dispatch (so the LLM avoids re-surfacing the same quotes).
export async function getRecentDeliveredRuns(
  newsletterId: string,
  limit: number = 3,
): Promise<Pick<NewsletterRun, 'id' | 'subject' | 'content' | 'generated_at'>[]> {
  const { data, error } = await supabase()
    .from('newsletter_runs')
    .select('id, subject, content, generated_at')
    .eq('newsletter_id', newsletterId)
    .in('status', ['delivered', 'partial_delivered', 'generated', 'generated_not_delivered'])
    .not('content', 'is', null)
    .order('generated_at', { ascending: false })
    .limit(limit);

  if (error) {
    console.error('[newsletter-runs] Failed to fetch recent delivered runs:', error);
    return [];
  }
  return data || [];
}

export interface PublicArchiveRun {
  id: string;
  newsletter_id: string;
  newsletter_name: string;
  subject: string | null;
  generated_at: string;
  tickers: string[];
}

// Public dispatch archive: delivered runs that belong to PUBLIC newsletters.
// Used by the sitemap and the per-issue permalink/ticker pages. Private/paid
// newsletters never enter the public index.
export async function getPublicDeliveredRuns(limit = 2000): Promise<PublicArchiveRun[]> {
  const { data, error } = await supabase()
    .from('newsletter_runs')
    .select('id, newsletter_id, subject, generated_at, tickers, newsletters_v2!inner(name, is_public)')
    .eq('status', 'delivered')
    .eq('newsletters_v2.is_public', true)
    .not('content', 'is', null)
    .order('generated_at', { ascending: false })
    .limit(limit);
  if (error) {
    console.error('[newsletter-runs] getPublicDeliveredRuns failed:', error);
    return [];
  }
  return (data || []).map((r: any) => ({
    id: r.id,
    newsletter_id: r.newsletter_id,
    newsletter_name: r.newsletters_v2?.name ?? 'Dispatch',
    subject: r.subject,
    generated_at: r.generated_at,
    tickers: r.tickers ?? [],
  }));
}

// Public dispatches that mention a given ticker, newest first. Powers the
// /tickers/[ticker] search/coverage page.
export async function getPublicRunsByTicker(ticker: string, limit = 60): Promise<PublicArchiveRun[]> {
  const patterns = tickerMatchPatterns(ticker);
  if (!patterns) return [];
  const keys = [...new Set(patterns.flatMap((pattern) => [pattern, pattern.toLowerCase(), pattern.toUpperCase()]))];
  const { data, error } = await supabase()
    .from('newsletter_runs')
    .select('id, newsletter_id, subject, generated_at, tickers, newsletters_v2!inner(name, is_public)')
    .eq('status', 'delivered')
    .eq('newsletters_v2.is_public', true)
    .overlaps('tickers', keys)
    .order('generated_at', { ascending: false })
    .limit(limit);
  if (error) {
    console.error('[newsletter-runs] getPublicRunsByTicker failed:', error);
    return [];
  }
  return (data || []).map((r: any) => ({
    id: r.id,
    newsletter_id: r.newsletter_id,
    newsletter_name: r.newsletters_v2?.name ?? 'Dispatch',
    subject: r.subject,
    generated_at: r.generated_at,
    tickers: r.tickers ?? [],
  }));
}

// Returns the last N runs across ALL newsletters — useful for admin health checks.
export async function getRecentRuns(limit: number = 50): Promise<NewsletterRun[]> {
  const { data, error } = await supabase()
    .from('newsletter_runs')
    .select('*')
    .order('generated_at', { ascending: false })
    .limit(limit);

  if (error) throw error;
  return data || [];
}
