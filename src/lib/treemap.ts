// Squarified treemap (Bruls et al.). Returns rects in the given w x h box, area ∝ value.
export interface Rect<T> { item: T; x: number; y: number; w: number; h: number }

export function squarify<T>(items: T[], value: (t: T) => number, W: number, H: number): Rect<T>[] {
  const sorted = items.filter((i) => value(i) > 0).sort((a, b) => value(b) - value(a));
  const total = sorted.reduce((s, i) => s + value(i), 0);
  if (!total) return [];
  const scale = (W * H) / total;
  const out: Rect<T>[] = [];
  let x = 0, y = 0, w = W, h = H;
  let row: { item: T; a: number }[] = [];
  const worst = (r: { a: number }[], side: number) => {
    const s = r.reduce((t, i) => t + i.a, 0), mx = Math.max(...r.map((i) => i.a)), mn = Math.min(...r.map((i) => i.a));
    return Math.max((side * side * mx) / (s * s), (s * s) / (side * side * mn));
  };
  const layout = () => {
    const s = row.reduce((t, i) => t + i.a, 0);
    if (w >= h) { // column on the left
      const cw = s / h; let cy = y;
      for (const r of row) { const rh = r.a / cw; out.push({ item: r.item, x, y: cy, w: cw, h: rh }); cy += rh; }
      x += cw; w -= cw;
    } else {
      const rh = s / w; let cx = x;
      for (const r of row) { const rw = r.a / rh; out.push({ item: r.item, x: cx, y, w: rw, h: rh }); cx += rw; }
      y += rh; h -= rh;
    }
    row = [];
  };
  for (const item of sorted) {
    const next = { item, a: value(item) * scale };
    const side = Math.min(w, h);
    if (row.length === 0 || worst([...row, next], side) <= worst(row, side)) row.push(next);
    else { layout(); row.push(next); }
  }
  if (row.length) layout();
  return out;
}
