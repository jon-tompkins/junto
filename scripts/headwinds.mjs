#!/usr/bin/env node
// Prototype: tiered headwind/tailwind read for one name.
// usage: node scripts/headwinds.mjs NVDA [sectorETF] [industryETF]
// needs JUNTO_SUPABASE_URL / JUNTO_SUPABASE_SERVICE_KEY in env (see ~/.openclaw-secrets.env)
const [T = 'NVDA', SECTOR = 'XLK', INDUSTRY = 'SMH'] = process.argv.slice(2).map((s) => s.toUpperCase());
const UA = { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36', Accept: 'application/json' };
const SB = process.env.JUNTO_SUPABASE_URL, K = process.env.JUNTO_SUPABASE_SERVICE_KEY;
const sb = (q) => fetch(`${SB}/rest/v1/${q}`, { headers: { apikey: K, Authorization: `Bearer ${K}` } }).then((r) => r.json());

async function closes(sym, cls = 'stocks') {
  const to = new Date().toISOString().slice(0, 10), from = new Date(Date.now() - 400 * 864e5).toISOString().slice(0, 10);
  const r = await fetch(`https://api.nasdaq.com/api/quote/${sym}/historical?assetclass=${cls}&fromdate=${from}&limit=400&todate=${to}`, { headers: UA }).then((r) => r.json());
  const rows = r?.data?.tradesTable?.rows ?? [];
  return rows.map((x) => ({ d: x.date, c: parseFloat(x.close.replace(/[$,]/g, '')) })).reverse(); // oldest→newest
}
const sma = (a, n) => (a.length >= n ? a.slice(-n).reduce((s, x) => s + x, 0) / n : null);
function trend(rows) {
  const c = rows.map((r) => r.c), last = c.at(-1), s50 = sma(c, 50), s200 = sma(c, 200);
  const hi = Math.max(...c.slice(-252)), lo = Math.min(...c.slice(-252));
  const ret = (n) => (c.length > n ? (last / c.at(-1 - n) - 1) * 100 : null);
  const d50 = s50 && (last / s50 - 1) * 100, d200 = s200 && (last / s200 - 1) * 100;
  // score -2..+2: price vs 50d, vs 200d, 50d vs 200d
  let score = 0;
  if (d50 != null) score += d50 > 0 ? 1 : -1;
  if (d200 != null) score += d200 > 0 ? 1 : -1;
  if (s50 && s200) score += s50 > s200 ? 0.5 : -0.5;
  const state = d200 > 0 && d50 > 0 ? 'UPTREND' : d200 > 0 ? 'PULLBACK' : d50 > 0 ? 'BOTTOMING' : 'FALLING';
  return { last, d50, d200, ret1m: ret(21), ret3m: ret(63), fromHi: (last / hi - 1) * 100, fromLo: (last / lo - 1) * 100, state, score };
}
const f = (x, p = 1) => (x == null ? '—' : `${x >= 0 ? '+' : ''}${x.toFixed(p)}%`);

const [spy, sec, ind, me] = await Promise.all([closes('SPY', 'etf'), closes(SECTOR, 'etf'), closes(INDUSTRY, 'etf'), closes(T)]);
const tiers = [['Market (SPY)', trend(spy)], [`Sector (${SECTOR})`, trend(sec)], [`Industry (${INDUSTRY})`, trend(ind)], [`${T} technicals`, trend(me)]];

// narrative: trusted-source stances, reporters excluded
const pos = await sb(`source_positions?ticker=eq.${T}&select=source_id,stance,conviction,since,last_mentioned,mark_alpha_pct,is_reaction`);
const src = await sb(`sources?id=in.(${[...new Set(pos.map((p) => p.source_id))].join(',')})&select=id,handle_or_url,is_reporter`);
const sm = Object.fromEntries(src.map((s) => [s.id, s]));
const live = pos.filter((p) => !sm[p.source_id]?.is_reporter && Date.now() - new Date(p.last_mentioned) < 30 * 864e5);
const sv = { bullish: 1, cautious: -0.3, neutral: 0, bearish: -1 };
const net = live.length ? live.reduce((s, p) => s + (sv[p.stance] ?? 0) * (p.conviction || 3), 0) / live.reduce((s, p) => s + (p.conviction || 3), 0) : null;
const bulls = live.filter((p) => p.stance === 'bullish').length, bears = live.filter((p) => p.stance === 'bearish').length;

// memetics (proxy; full-text cashtag scan times out on content_twitter): how many NEW
// trusted voices picked the name up recently, and how many are active in the last week.
const d = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
const reporters = new Set(src.filter((s) => s.is_reporter).map((s) => s.id));
const real = pos.filter((p) => !reporters.has(p.source_id));
const newWeek = real.filter((p) => p.since >= d(7)).length, newMonth = real.filter((p) => p.since >= d(30)).length;
const activeWeek = real.filter((p) => p.last_mentioned >= d(7)).length;
const velocity = newMonth ? (newWeek / newMonth) * 4.3 : null; // 1.0x = this week matches the 30d average pace
const authors = activeWeek, reach = real.length;
const w1 = { length: newWeek }, rate0 = newMonth / 4.3;

console.log(`\n=== ${T}: headwinds & tailwinds ===`);
for (const [n, t] of tiers) console.log(`${n.padEnd(20)} ${t.state.padEnd(9)} px ${t.last.toFixed(2)}  vs50d ${f(t.d50)}  vs200d ${f(t.d200)}  1m ${f(t.ret1m)}  3m ${f(t.ret3m)}  off-high ${f(t.fromHi)}`);
console.log(`Narrative (trusted)  net ${net == null ? '—' : net.toFixed(2)} (-1..+1)  ${bulls} bull / ${bears} bear / ${live.length} live of ${pos.length}`);
console.log(`Memetics (proxy)     ${newWeek} new tracked voices this week vs ${rate0.toFixed(1)}/wk 30d pace (${velocity == null ? '—' : velocity.toFixed(1) + 'x'})  ${activeWeek}/${real.length} voices active in 7d`);
console.log(JSON.stringify({ tiers: Object.fromEntries(tiers.map(([n, t]) => [n, t.score])), narrative: net, memetics: velocity }));
