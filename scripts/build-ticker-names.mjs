// Rebuilds src/lib/synthesis/ticker-names.json: symbol -> company name for US listings,
// from Nasdaq's public screener. The dispatch writer is given these names so it does not
// guess what a ticker stands for. Symbols our analysts use for a crypto token are left out.
// Run: SUPABASE_URL=... SUPABASE_SERVICE_KEY=... node scripts/build-ticker-names.mjs
import { writeFileSync } from 'node:fs';

const MIN_CAP = 300e6; // below this, keep only names our analysts have mentioned
const res = await fetch('https://api.nasdaq.com/api/screener/stocks?tableonly=true&limit=25&download=true', {
  headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
});
const rows = (await res.json()).data.rows;
if (rows.length < 5000) throw new Error(`only ${rows.length} listings returned`);

const { SUPABASE_URL: url, SUPABASE_SERVICE_KEY: key } = process.env;
const votes = {};
for (let offset = 0; ; offset += 1000) {
  const r = await fetch(`${url}/rest/v1/source_positions?select=ticker,asset_class&order=source_id,ticker&limit=1000&offset=${offset}`, {
    headers: { apikey: key, Authorization: `Bearer ${key}` },
  });
  if (!r.ok) throw new Error(`source_positions: ${r.status} ${await r.text()}`);
  const page = await r.json();
  for (const p of page) {
    const v = (votes[p.ticker.toUpperCase()] ??= { crypto: 0, other: 0 });
    v[p.asset_class === 'crypto' ? 'crypto' : 'other']++;
  }
  if (page.length < 1000) break;
}

const SHARE_CLASS = /\s+(?:Class [A-Z]\b|Common (?:Stock|Shares?|Units?)|Ordinary Shares?|American Depositary|Depositary|Capital Stock|Subordinate Voting|\(?each representing|\(?The\)?\s+Common).*$/i;
const NOT_COMPANY = /preferred|warrant|\bnotes? due|\brights?\b|debenture/i;
const out = {};
for (const { symbol, name, marketCap } of rows) {
  if (!/^[A-Z]{1,5}$/.test(symbol) || NOT_COMPANY.test(name)) continue;
  const v = votes[symbol];
  if (v && v.crypto >= v.other) continue;
  if (!v && !(Number(marketCap) >= MIN_CAP)) continue;
  out[symbol] = name.replace(SHARE_CLASS, '').replace(/[,\s]+$/, '').trim();
}
const sorted = Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
writeFileSync(new URL('../src/lib/synthesis/ticker-names.json', import.meta.url), JSON.stringify(sorted, null, 0).replaceAll('","', '",\n"') + '\n');
console.log(`${Object.keys(sorted).length} names`);
