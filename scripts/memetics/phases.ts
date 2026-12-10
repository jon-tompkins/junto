// Daily 50kfeet/myjunto phase history for a ticker, using the production classifier.
//   npx tsx scripts/memetics/phases.ts IGV 2020-01-01 2025-12-31  → JSON [{d, c, phase}] on stdout
import { classifyPhase } from '../../src/lib/technicals/phase';

async function main() {
  const [t, from, to] = process.argv.slice(2);
  const p1 = Math.floor(Date.parse(from) / 1000) - 400 * 86400, p2 = Math.floor(Date.parse(to) / 1000);
  const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${t}?period1=${p1}&period2=${p2}&interval=1d`, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  const j: any = await r.json();
  const res = j.chart.result[0];
  const d: string[] = res.timestamp.map((s: number) => new Date(s * 1000).toISOString().slice(0, 10));
  const c: number[] = res.indicators.adjclose[0].adjclose;
  const out = [];
  for (let i = 0; i < d.length; i++) {
    if (d[i] < from || c[i] == null) continue;
    const s = Math.max(0, i - 299);
    const ph = classifyPhase({ d: d.slice(s, i + 1), c: c.slice(s, i + 1).map((x) => x ?? NaN) });
    out.push({ d: d[i], c: +c[i].toFixed(4), phase: ph?.phase ?? null });
  }
  console.log(JSON.stringify(out));
}
main();
