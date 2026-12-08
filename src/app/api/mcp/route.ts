import { NextRequest, NextResponse, after } from 'next/server';
import { createHash } from 'crypto';
import { getSupabase } from '@/lib/db/client';
import { getSourceHitRates } from '@/lib/leaderboard';
import { isScoredInstrument, presentOpenPosition } from '@/lib/instruments';
import { getProfileByHandle } from '@/lib/db/source-analyst-profiles';
import { PHASES, PHASE_BLURB } from '@/lib/technicals/phase';
import { LIVE_DAYS, getTickerRows, type TickerRow } from '@/lib/public-feed/tickers';
import { isPositionActive, positionActiveSince } from '@/lib/position-freshness';
import { SCREEN_LENSES, hlSignals, juntoSignals, listLenses } from '@/lib/lenses';
import { GET as getMacroBundle } from '@/app/api/public/v1/macro/route';
import { collapseThemeRows } from '@/lib/positions/theme-keys';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// myjunto MCP connector — stateless Streamable HTTP (JSON-RPC over POST, JSON responses).
// Open for now (Jon, Dec 7: "we can gate later when people care"). Add it to Claude/ChatGPT/Cursor
// as a remote MCP server at https://www.myjunto.xyz/api/mcp.

const PROTOCOL = '2025-06-18';
const CROWDS = ['bullish', 'bearish', 'split', 'quiet'] as const;
const PHASE_DOC = PHASES.map((p) => `${p}: ${PHASE_BLURB[p]}`).join(' ');

const INSTRUCTIONS = `myjunto tracks ~1,600 stocks, ETFs and crypto. For each it computes a daily, price-only trend phase (${PHASE_DOC}) and records what tracked X/Twitter analysts ("voices") are saying, with each voice's scored track record. "Smart money" voices pass a long-horizon, benchmark-beating track-record test. Wire/news reporter accounts are excluded from crowd counts. Crowd lean needs ≥3 voices: bullish/bearish when net lean ≥ 1/3 either way, else split; <3 = quiet. Stances are opinions, not advice.`;

const phaseEnum = { type: 'array', items: { type: 'string', enum: [...PHASES] } };
const TOOLS = [
  {
    name: 'screen_tickers',
    description:
      'Screen every tracked name by its own trend phase, its sector ETF and industry ETF phase, crowd lean of tracked voices, sector, and smart-money interest. Returns a ranked list. Crypto names use BTC as their sector benchmark.',
    inputSchema: {
      type: 'object',
      properties: {
        phase: { ...phaseEnum, description: 'Name trend phase(s) to include.' },
        sector_phase: { ...phaseEnum, description: "Sector ETF phase(s) (e.g. XLK's phase for a tech stock)." },
        industry_phase: { ...phaseEnum, description: 'Industry ETF phase(s) (SMH, IGV, XBI…).' },
        crowd: { type: 'array', items: { type: 'string', enum: [...CROWDS] }, description: 'Crowd lean of tracked voices.' },
        sector: { type: 'array', items: { type: 'string' }, description: 'Sector names, e.g. Technology, Health Care, Crypto, Energy, Finance.' },
        kind: { type: 'string', enum: ['name', 'etf'], description: 'Single names only, or index/sector/industry ETFs only.' },
        smart_money_only: { type: 'boolean', description: 'Only names where a smart-money voice holds a live view.' },
        turned_within_days: { type: 'integer', minimum: 1, maximum: 60, description: 'Only names whose phase changed within this many days.' },
        query: { type: 'string', description: 'Substring match on ticker or industry.' },
        sort: { type: 'string', enum: ['voices', 'net', 'r20', 'r60', 'd50', 'd200', 'offHigh', 'phase_since'], description: 'Sort key (default voices = most-discussed).' },
        ascending: { type: 'boolean', description: 'Sort ascending (default descending).' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Max rows (default 25).' },
      },
    },
  },
  {
    name: 'get_ticker',
    description:
      'Full read on one ticker: trend phase and since when, price vs 50/200-day averages, sector and industry phase, crowd lean, and every tracked voice with a live stance (stance, note, conviction, last mentioned, track record, smart-money flag).',
    inputSchema: { type: 'object', properties: { ticker: { type: 'string', description: 'Symbol, e.g. NVDA, BTC, XLE.' } }, required: ['ticker'] },
  },
  {
    name: 'get_market',
    description:
      'Market from 50,000 feet: trend phase of SPY/QQQ/IWM/BTC/gold/bonds/dollar/oil, the most important phase turns of the past week, and how tracked voices lean on each macro asset (with the top macro voices and their records).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'list_lenses',
    description:
      'List lenses: curated or auto-ranked sets of voices (juntos, e.g. sector Smart Money), the HL Top Traders decision engine, and saved screens. Use get_lens_signals with an id to see what a lens is saying now.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'get_lens_signals',
    description:
      "Recent signals from one lens. Junto lenses: each voice's recent calls (ticker, stance, note, whether it's a new call, return since, the name's trend phase, the voice's record). Engine lens: HL top-trader signals with the engine's decision and forward returns. Screen lenses: the current matching names.",
    inputSchema: {
      type: 'object',
      properties: {
        lens: { type: 'string', description: 'Lens id from list_lenses, e.g. junto:<uuid>, engine:hl-top-traders, screen:fresh-turns-up.' },
        days: { type: 'integer', minimum: 1, maximum: 60, description: 'Look-back window in days (default 7).' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Max signals (default 50).' },
      },
      required: ['lens'],
    },
  },
  {
    name: 'get_source',
    description: "One tracked voice (X handle): profile summary, track record (hit rate, alpha vs SPY/BTC, smart-money status), and all live positions.",
    inputSchema: { type: 'object', properties: { handle: { type: 'string', description: 'X handle, with or without @.' } }, required: ['handle'] },
  },
];

function crowdOf(s: TickerRow['social']): (typeof CROWDS)[number] {
  if (!s || s.bull + s.bear < 3) return 'quiet';
  const n = s.net ?? 0;
  return n >= 1 / 3 ? 'bullish' : n <= -1 / 3 ? 'bearish' : 'split';
}

function compact(r: TickerRow) {
  return {
    ticker: r.ticker,
    label: r.label ?? undefined,
    sector: r.sector,
    industry: r.industry,
    phase: r.phase,
    phase_since: r.phase_since,
    prev_phase: r.prev_phase ?? undefined,
    close: r.close,
    chg_1m_pct: r.r20,
    vs_50d_pct: r.d50,
    vs_200d_pct: r.d200,
    off_high_pct: r.offHigh,
    sector_etf: r.sector_etf,
    sector_phase: r.sector_phase,
    industry_etf: r.industry_etf,
    industry_phase: r.industry_phase,
    crowd: crowdOf(r.social),
    voices: r.social ? { bull: r.social.bull, bear: r.social.bear, neutral: r.social.neutral, smart_bull: r.social.smart_bull, smart_bear: r.social.smart_bear, last: r.social.last } : null,
  };
}

async function screen(a: any) {
  const rows = await getTickerRows();
  const has = (v: unknown) => Array.isArray(v) && v.length > 0;
  const lower = (v: string[]) => v.map((x) => String(x).toLowerCase());
  const sectors = has(a.sector) ? lower(a.sector) : null;
  const q = typeof a.query === 'string' ? a.query.trim().toLowerCase() : '';
  const cut = a.turned_within_days ? new Date(Date.now() - a.turned_within_days * 864e5).toISOString().slice(0, 10) : null;
  const out = rows.filter((r) => {
    if (has(a.phase) && !a.phase.includes(r.phase)) return false;
    if (has(a.sector_phase) && !a.sector_phase.includes(r.sector_phase)) return false;
    if (has(a.industry_phase) && !a.industry_phase.includes(r.industry_phase)) return false;
    if (has(a.crowd) && !a.crowd.includes(crowdOf(r.social))) return false;
    if (sectors && !(r.sector && sectors.includes(r.sector.toLowerCase()))) return false;
    if (a.kind === 'name' && r.kind !== 'name') return false;
    if (a.kind === 'etf' && r.kind === 'name') return false;
    if (a.smart_money_only && !(r.social && r.social.smart_bull + r.social.smart_bear > 0)) return false;
    if (cut && !(r.prev_phase && r.prev_phase !== r.phase && (r.phase_since ?? '') >= cut)) return false;
    if (q && !(r.ticker.toLowerCase().includes(q) || (r.industry ?? '').toLowerCase().includes(q))) return false;
    return true;
  });
  const key = a.sort ?? 'voices';
  const val = (r: TickerRow): any =>
    key === 'voices' ? r.social?.voices ?? null : key === 'net' ? (r.social && r.social.bull + r.social.bear >= 3 ? r.social.net : null) : (r as any)[key] ?? null;
  const dir = a.ascending ? 1 : -1;
  out.sort((x, y) => {
    const p = val(x), q2 = val(y);
    if (p == null && q2 == null) return x.ticker.localeCompare(y.ticker);
    if (p == null) return 1;
    if (q2 == null) return -1;
    return (p < q2 ? -1 : p > q2 ? 1 : 0) * dir;
  });
  const limit = Math.min(Math.max(Number(a.limit) || 25, 1), 100);
  return { matched: out.length, universe: rows.length, live_days: LIVE_DAYS, rows: out.slice(0, limit).map(compact) };
}

async function ticker(a: any) {
  const t = String(a.ticker ?? '').trim().toUpperCase().replace(/^\$/, '');
  if (!t) throw new Error('ticker is required');
  const rows = await getTickerRows();
  const row = rows.find((r) => r.ticker === t);
  const sb = getSupabase();
  const liveCut = new Date(Date.now() - LIVE_DAYS * 864e5).toISOString().slice(0, 10);
  const [posRes, hits] = await Promise.all([
    sb.from('source_positions')
      .select('source_id, stance, since, last_mentioned, conviction, mentions, note, mark_return_pct')
      .eq('ticker', t)
      .gte('last_mentioned', liveCut)
      .order('last_mentioned', { ascending: false })
      .limit(200),
    getSourceHitRates(20).catch(() => []),
  ]);
  if (posRes.error) throw new Error(posRes.error.message);
  const pos = (posRes.data ?? []) as any[];
  // source_positions has no FK to sources, so look the handles up separately.
  const ids = [...new Set(pos.map((p) => p.source_id))];
  const srcRes = ids.length ? await sb.from('sources').select('id, handle_or_url, is_reporter').in('id', ids) : { data: [] as any[], error: null };
  if (srcRes.error) throw new Error(srcRes.error.message);
  const srcMap = new Map(((srcRes.data ?? []) as any[]).map((x) => [x.id, x]));
  for (const p of pos) p.source = srcMap.get(p.source_id);
  const rec = new Map(hits.map((h) => [h.source_id, h]));
  const voices: any[] = [];
  const seen = new Set<string>();
  const wire: string[] = [];
  for (const p of pos) {
    const handle = String(p.source?.handle_or_url ?? '').replace(/^@/, '');
    if (!handle) continue;
    if (seen.has(p.source_id)) continue;
    seen.add(p.source_id);
    if (p.source?.is_reporter) { wire.push(handle); continue; }
    const h = rec.get(p.source_id);
    voices.push({
      handle,
      stance: p.stance,
      since: p.since,
      last_mentioned: p.last_mentioned,
      conviction: p.conviction,
      mentions: p.mentions,
      note: p.note,
      return_since_call_pct: isScoredInstrument(t, p.since) ? p.mark_return_pct : null,
      smart_money: !!h?.is_smart_money,
      hit_rate: h?.hit_rate ?? null,
      scored_calls: h?.scored ?? 0,
      avg_alpha_pct: h?.avg_alpha_pct ?? null,
    });
  }
  voices.sort((x, y) => Number(y.smart_money) - Number(x.smart_money) || y.scored_calls - x.scored_calls);
  if (!row && !voices.length) return { ticker: t, found: false, note: 'Not in the myjunto universe and no live voices.' };
  return { ...(row ? compact(row) : { ticker: t, phase: null }), live_days: LIVE_DAYS, voice_list: voices.slice(0, 60), wire_mentions: wire.length, web: `https://www.myjunto.xyz/tickers/${encodeURIComponent(t)}` };
}

async function market() {
  const res = await getMacroBundle();
  const j: any = await res.json();
  if (j.error) throw new Error(j.error);
  return {
    generated: j.generated,
    market: (j.market ?? []).map(({ spark, ...m }: any) => m),
    phase_turns_7d: (j.changes ?? []).slice(0, 40),
    macro_lean: (j.macro ?? []).map((m: any) => ({ ...m, voices: m.voices.slice(0, 6).map((v: any) => ({ handle: v.handle, lean: v.lean, via: v.via, smart: v.smart })) })),
    top_macro_voices: (j.voices ?? []).slice(0, 15).map(({ avatar, ...v }: any) => v),
  };
}

async function source(a: any) {
  const handle = String(a.handle ?? '').trim().replace(/^@/, '').toLowerCase();
  if (!handle) throw new Error('handle is required');
  const profile: any = await getProfileByHandle(handle);
  const sb = getSupabase();
  const { data: src } = await sb.from('sources').select('id, handle_or_url, is_reporter').ilike('handle_or_url', handle).maybeSingle();
  if (!src && !profile) return { handle, found: false };
  const id = (src as any)?.id;
  const activeSince = positionActiveSince();
  const [posRes, hits] = await Promise.all([
    id
      ? sb.from('source_positions')
          .select('ticker, stance, since, last_mentioned, conviction, note, mark_return_pct, asset_class')
          .eq('source_id', id)
          // Date filter before the limit so expired rows (common on quiet accounts)
          // cannot crowd out live ones. Null last_mentioned falls back to since.
          .or(`last_mentioned.gte.${activeSince},and(last_mentioned.is.null,since.gte.${activeSince})`)
          .order('last_mentioned', { ascending: false, nullsFirst: false })
          .limit(100)
      : Promise.resolve({ data: [] as any[] }),
    getSourceHitRates(1).catch(() => []),
  ]);
  const h: any = hits.find((x) => x.source_id === id);
  // Quiet accounts are never re-synthesized, so rows past the expiry window
  // still sit in the table. They are not live positions.
  const positions = collapseThemeRows(
    ((posRes.data ?? []) as Array<{ ticker: string; last_mentioned?: string | null; since?: string | null; asset_class?: string | null }>).filter((p) => isPositionActive(p)),
  );
  return {
    handle: (src as any)?.handle_or_url ?? handle,
    wire_account: !!(src as any)?.is_reporter,
    summary: profile?.summary ?? null,
    track_record: h
      ? { smart_money: h.is_smart_money, smart_summary: h.smart_summary, hit_rate: h.hit_rate, scored_calls: h.scored, avg_alpha_pct: h.avg_alpha_pct, reaction_rate: h.reaction_rate }
      : null,
    positions: positions.map((p) => {
      const view = presentOpenPosition(p.ticker, p);
      return isScoredInstrument(p.ticker, p.since) ? p : { ...view, mark_return_pct: null };
    }),
    web: `https://www.myjunto.xyz/sources/${encodeURIComponent(handle)}`,
  };
}

async function lensSignals(a: any) {
  const id = String(a.lens ?? '').trim();
  const days = Math.min(Math.max(Number(a.days) || 7, 1), 60);
  const limit = Math.min(Math.max(Number(a.limit) || 50, 1), 200);
  if (id.startsWith('junto:')) return juntoSignals(id.slice(6), days, limit);
  if (id === 'engine:hl-top-traders') return hlSignals(days, limit);
  const preset = SCREEN_LENSES[id];
  if (preset) return { lens: id, name: preset.name, ...(await screen({ ...preset.args, limit: Math.min(limit, 100) })) };
  throw new Error(`Unknown lens "${id}". Call list_lenses for ids.`);
}

const HANDLERS: Record<string, (a: any) => Promise<unknown>> = {
  screen_tickers: screen,
  get_ticker: ticker,
  get_market: market,
  get_source: source,
  list_lenses: async () => ({ lenses: await listLenses() }),
  get_lens_signals: lensSignals,
};

// ── usage log (demand data for lenses) ─────────────────────────────────────
type Ctx = { ua: string | null; ipHash: string | null };
function logCall(ctx: Ctx, row: { method: string; tool?: string; lens?: string | null; args?: unknown; client?: string | null; ok: boolean; ms: number }) {
  const write = async () => {
    try {
      await getSupabase().from('mcp_calls').insert({
        method: row.method,
        tool: row.tool ?? null,
        lens: row.lens ?? null,
        args: row.args ?? null,
        client: row.client ?? null,
        ua: ctx.ua?.slice(0, 200) ?? null,
        ip_hash: ctx.ipHash,
        ok: row.ok,
        ms: row.ms,
      });
    } catch (e: any) {
      console.error('[mcp] log failed', e?.message);
    }
  };
  try {
    after(write); // runs after the response is sent
  } catch {
    void write(); // outside a request scope (tests)
  }
}

async function handle(msg: any, ctx: Ctx): Promise<any | null> {
  const { id, method, params } = msg ?? {};
  const ok = (result: unknown) => ({ jsonrpc: '2.0', id, result });
  const err = (code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
  if (id === undefined || id === null) return null; // notification
  switch (method) {
    case 'initialize':
      logCall(ctx, { method, client: [params?.clientInfo?.name, params?.clientInfo?.version].filter(Boolean).join(' ') || null, ok: true, ms: 0 });
      return ok({
        protocolVersion: params?.protocolVersion ?? PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'myjunto', title: 'myjunto market intelligence', version: '1.0.0' },
        instructions: INSTRUCTIONS,
      });
    case 'ping':
      return ok({});
    case 'tools/list':
      return ok({ tools: TOOLS });
    case 'tools/call': {
      const fn = HANDLERS[params?.name];
      if (!fn) return err(-32602, `Unknown tool: ${params?.name}`);
      const t0 = Date.now();
      const args = params?.arguments ?? {};
      const lens = params?.name === 'get_lens_signals' ? String(args.lens ?? '') : null;
      try {
        const data = await fn(args);
        logCall(ctx, { method, tool: params.name, lens, args, ok: true, ms: Date.now() - t0 });
        return ok({ content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data });
      } catch (e: any) {
        logCall(ctx, { method, tool: params.name, lens, args, ok: false, ms: Date.now() - t0 });
        return ok({ content: [{ type: 'text', text: `Error: ${e?.message ?? 'failed'}` }], isError: true });
      }
    }
    default:
      return err(-32601, `Method not found: ${method}`);
  }
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type, mcp-protocol-version, mcp-session-id, authorization',
};

export async function POST(req: NextRequest) {
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, { status: 400, headers: CORS });
  }
  const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim();
  const ctx: Ctx = { ua: req.headers.get('user-agent'), ipHash: ip ? createHash('sha256').update(`mcp:${ip}`).digest('hex').slice(0, 16) : null };
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map((m) => handle(m, ctx)))).filter(Boolean);
    return out.length ? NextResponse.json(out, { headers: CORS }) : new NextResponse(null, { status: 202, headers: CORS });
  }
  const out = await handle(body, ctx);
  return out ? NextResponse.json(out, { headers: CORS }) : new NextResponse(null, { status: 202, headers: CORS });
}

// No server-initiated stream. Per the Streamable HTTP spec, a client GET asking for SSE must get 405
// (a 200 JSON body there can stall clients that probe for a stream); browsers still get the pointer.
export async function GET(req: NextRequest) {
  if ((req.headers.get('accept') ?? '').includes('text/event-stream')) {
    return new NextResponse(null, { status: 405, headers: { ...CORS, Allow: 'POST, OPTIONS' } });
  }
  return NextResponse.json(
    { name: 'myjunto MCP', transport: 'streamable-http', endpoint: 'POST https://www.myjunto.xyz/api/mcp', tools: TOOLS.map((t) => t.name) },
    { status: 200, headers: CORS },
  );
}

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}
