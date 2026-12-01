// Scans src/app for pages and the links between them -> src/lib/sitemap/generated.json.
// Edges = any string literal in a file that resolves to a page route (hrefs, router.push,
// redirect, nav arrays). Files under src/components + layout count as "(shared)" sources.
// Run: npm run sitemap   (a test fails if the committed JSON is stale)
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const APP = path.join(ROOT, 'src/app');

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}

export function buildSitemap() {
  const files = walk(APP);
  const pageFiles = files.filter((f) => /\/page\.tsx$/.test(f));
  const routes = pageFiles.map((f) => {
    const r = f.slice(APP.length).replace(/\/page\.tsx$/, '').replace(/\/\([^/]+\)/g, '') || '/';
    return { route: r, file: path.relative(ROOT, f) };
  }).sort((a, b) => a.route.localeCompare(b.route));

  const match = (href) => {
    let h = href.split(/[?#]/)[0].replace(/\$\{[^}]*\}/g, '\u0000').replace(/\/+$/, '') || '/';
    const segs = h.split('/').filter(Boolean);
    let best = null;
    for (const { route } of routes) {
      const rs = route.split('/').filter(Boolean);
      if (rs.length !== segs.length) continue;
      let dyn = 0, ok = true;
      for (let i = 0; i < rs.length; i++) {
        if (rs[i].startsWith('[')) { dyn++; continue; }
        if (rs[i] !== segs[i]) { ok = false; break; }
      }
      if (ok && (!best || dyn < best.dyn)) best = { route, dyn };
    }
    return best?.route ?? null;
  };

  const literalRe = /[`'"](\/[A-Za-z0-9_\-/\[\]${}.?=&#]*)[`'"]/g;
  const scan = (file) => {
    const src = fs.readFileSync(file, 'utf8');
    const out = new Set();
    for (const m of src.matchAll(literalRe)) {
      const r = match(m[1]);
      if (r) out.add(r);
    }
    return { out, src };
  };

  const compDir = path.join(ROOT, 'src/components');
  const shared = [...walk(compDir), path.join(APP, 'layout.tsx')].filter((f) => /\.tsx$/.test(f) && fs.existsSync(f));

  const nodes = {};
  for (const { route, file } of routes) {
    const { out, src } = scan(path.join(ROOT, file));
    out.delete(route);
    const lines = src.split('\n').length;
    const red = src.match(/redirect\(\s*[`'"](\/[^`'"?#]*)/);
    nodes[route] = { route, file, loc: lines, linksTo: [...out].sort(), redirectsTo: red && lines < 45 ? match(red[1]) : null, from: [] };
  }
  const sharedLinks = {};
  for (const f of shared) {
    const { out } = scan(f);
    if (out.size) sharedLinks[path.relative(ROOT, f).replace('src/', '')] = [...out].sort();
  }
  for (const n of Object.values(nodes)) for (const t of n.linksTo) if (nodes[t]) nodes[t].from.push(n.route);
  for (const [f, targets] of Object.entries(sharedLinks)) for (const t of targets) if (nodes[t]) nodes[t].from.push(`(shared) ${f}`);
  for (const n of Object.values(nodes)) n.from = [...new Set(n.from)].sort();

  let crons = [];
  try { crons = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8')).crons || []; } catch {}
  const apiGroups = {};
  for (const f of files.filter((x) => /\/route\.ts$/.test(x))) {
    const seg = f.slice(APP.length).split('/').filter(Boolean);
    const g = seg[0] === 'api' ? `/api/${seg[1]}` : '/' + seg[0];
    apiGroups[g] = (apiGroups[g] || 0) + 1;
  }
  const publicHtml = fs.readdirSync(path.join(ROOT, 'public')).filter((f) => f.endsWith('.html')).sort();

  return { nodes: Object.values(nodes), sharedLinks, crons, apiGroups, publicHtml };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const out = path.join(ROOT, 'src/lib/sitemap/generated.json');
  fs.writeFileSync(out, JSON.stringify(buildSitemap(), null, 1) + '\n');
  console.log('wrote', path.relative(ROOT, out));
}
