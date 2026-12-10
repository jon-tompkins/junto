// Precompute a 2D layout for src/data/pods.json (pods kept apart, members pulled together).
// usage: node scripts/intel/layout.mjs src/data/pods.json
import fs from 'node:fs';
const f = process.argv[2];
const d = JSON.parse(fs.readFileSync(f, 'utf8'));
const W = 1000, H = 760;
let s = 11; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
const cs = [...new Set(d.nodes.map((n) => n.c))].sort((a, b) => a - b);
const center = Object.fromEntries(cs.map((c, i) => {
  const a = (i / cs.length) * Math.PI * 2;
  return [c, { x: W / 2 + Math.cos(a) * W * 0.36, y: H / 2 + Math.sin(a) * H * 0.34 }];
}));
const N = d.nodes.map((n) => ({ n, x: center[n.c].x + (rnd() - 0.5) * 80, y: center[n.c].y + (rnd() - 0.5) * 80, vx: 0, vy: 0 }));
const idx = Object.fromEntries(N.map((p, i) => [p.n.id, i]));
const L = d.links.filter((l) => idx[l.s] != null && idx[l.t] != null);
for (let it = 0; it < 400; it++) {
  const cool = 1 - it / 400;
  for (let i = 0; i < N.length; i++) for (let j = i + 1; j < N.length; j++) {
    const a = N[i], b = N[j]; let dx = a.x - b.x, dy = a.y - b.y; let r2 = dx * dx + dy * dy || 0.01;
    const k = (a.n.c === b.n.c ? 1100 : 2200) / r2; const r = Math.sqrt(r2);
    a.vx += (dx / r) * k; a.vy += (dy / r) * k; b.vx -= (dx / r) * k; b.vy -= (dy / r) * k;
  }
  for (const l of L) {
    const a = N[idx[l.s]], b = N[idx[l.t]]; const same = a.n.c === b.n.c;
    const dx = b.x - a.x, dy = b.y - a.y; const k = (same ? 0.004 : 0.0006) * (l.kind === 'direct' ? Math.min(3, Math.log1p(l.w)) : 1);
    a.vx += dx * k; a.vy += dy * k; b.vx -= dx * k; b.vy -= dy * k;
  }
  for (const p of N) {
    const c = center[p.n.c]; p.vx += (c.x - p.x) * 0.02; p.vy += (c.y - p.y) * 0.02;
    p.x += Math.max(-20, Math.min(20, p.vx)) * cool; p.y += Math.max(-20, Math.min(20, p.vy)) * cool; p.vx *= 0.5; p.vy *= 0.5;
  }
}
const xs = N.map((p) => p.x), ys = N.map((p) => p.y);
const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
for (const p of N) { p.n.x = Math.round(((p.x - x0) / (x1 - x0)) * (W - 80) + 40); p.n.y = Math.round(((p.y - y0) / (y1 - y0)) * (H - 80) + 40); }
d.w = W; d.h = H; d.links = L;
fs.writeFileSync(f, JSON.stringify(d));
console.log('laid out', N.length, 'nodes', L.length, 'links');
