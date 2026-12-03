// Run the phase refresh locally: npx tsx scripts/technicals-refresh.ts [TICKER ...]
// needs SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY (or JUNTO_SUPABASE_* from ~/.openclaw-secrets.env)
process.env.SUPABASE_URL ||= process.env.JUNTO_SUPABASE_URL;
process.env.SUPABASE_SERVICE_ROLE_KEY ||= process.env.JUNTO_SUPABASE_SERVICE_KEY;
(async () => {
  const { refreshTechnicals } = await import('../src/lib/technicals/refresh');
  const only = process.argv.slice(2).map((s) => s.toUpperCase());
  const r = await refreshTechnicals({ budgetMs: Number(process.env.BUDGET_MS || 280_000), concurrency: 4, only: only.length ? only : undefined });
  console.log(JSON.stringify(r));
})();
