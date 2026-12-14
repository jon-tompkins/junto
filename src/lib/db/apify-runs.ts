import { getSupabase } from './client';

const supabase = () => getSupabase();

export interface ApifyPendingRun {
  id: string;
  run_id: string;
  handle_source_map: Record<string, string>;
  since_date: string | null;
  started_at: string;
  completed_at: string | null;
  status: 'pending' | 'completed' | 'failed';
  error: string | null;
}

export async function createPendingRun(args: {
  runId: string;
  handleSourceMap: Record<string, string>;
  sinceDate?: string | null;
}): Promise<ApifyPendingRun> {
  const { data, error } = await supabase()
    .from('apify_pending_runs')
    .insert({
      run_id: args.runId,
      handle_source_map: args.handleSourceMap,
      since_date: args.sinceDate ?? null,
    })
    .select()
    .single();

  if (error) throw error;
  return data;
}

export async function listPendingRuns(): Promise<ApifyPendingRun[]> {
  const { data, error } = await supabase()
    .from('apify_pending_runs')
    .select('*')
    .eq('status', 'pending')
    .order('started_at', { ascending: true });

  if (error) throw error;
  return data || [];
}

/** Collected runs started since `sinceIso`, for working out where each handle's next pull begins. */
export async function listCompletedRunsSince(
  sinceIso: string,
): Promise<Pick<ApifyPendingRun, 'started_at' | 'error' | 'handle_source_map'>[]> {
  const { data, error } = await supabase()
    .from('apify_pending_runs')
    .select('started_at, error, handle_source_map')
    .eq('status', 'completed')
    .gte('started_at', sinceIso)
    .order('started_at', { ascending: false });

  if (error) throw error;
  return data || [];
}

export async function markRunCompleted(id: string, storeErrors?: string): Promise<void> {
  const { error } = await supabase()
    .from('apify_pending_runs')
    .update({
      status: 'completed',
      completed_at: new Date().toISOString(),
      // Partial-ingest diagnostics: the run succeeded but some handles failed to store.
      ...(storeErrors ? { error: storeErrors.slice(0, 2000) } : {}),
    })
    .eq('id', id);

  if (error) throw error;
}

export async function markRunFailed(id: string, errorMsg: string): Promise<void> {
  const { error } = await supabase()
    .from('apify_pending_runs')
    .update({
      status: 'failed',
      completed_at: new Date().toISOString(),
      error: errorMsg.slice(0, 1000),
    })
    .eq('id', id);

  if (error) throw error;
}
