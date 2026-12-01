import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { REGISTRY } from './registry';

const APP = path.join(process.cwd(), 'src/app');
function pages(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) pages(p, out);
    else if (e.name === 'page.tsx') out.push(p.slice(APP.length).replace(/\/page\.tsx$/, '').replace(/\/\([^/]+\)/g, '') || '/');
  }
  return out;
}

test('every page route is described in the sitemap registry', () => {
  const missing = pages(APP).filter((r) => !REGISTRY[r]);
  assert.deepEqual(missing, [], `add to src/lib/sitemap/registry.ts, then run: npm run sitemap`);
});

test('registry has no stale routes', () => {
  const all = new Set(pages(APP));
  assert.deepEqual(Object.keys(REGISTRY).filter((r) => !all.has(r)), []);
});

test('generated.json is up to date (run: npm run sitemap)', () => {
  const g = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'src/lib/sitemap/generated.json'), 'utf8'));
  assert.deepEqual(g.nodes.map((n: any) => n.route).sort(), pages(APP).sort());
});
