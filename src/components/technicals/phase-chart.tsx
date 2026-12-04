import { PHASES, PHASE_LABEL } from '@/lib/technicals/phase';
import { phaseRuns, type PhaseSeries } from '@/lib/technicals/series';
import { PHASE_TEXT } from './phase-chip';

// Server-rendered SVG: ~1y of closes (log scale) with 20/50/200-day averages, the
// background shaded by the trend phase the classifier read on each day, and a solid
// phase strip along the bottom. preserveAspectRatio="none" + non-scaling strokes keep
// lines crisp at any width; all text lives in HTML so it never stretches.

const W = 1000, H = 300, STRIP = 14;
const LINES = [
  { key: 's200', label: '200d', stroke: 'rgb(192 132 252)', width: 1.5, dash: undefined },
  { key: 's50', label: '50d', stroke: 'rgb(var(--t-brass))', width: 1.5, dash: undefined },
  { key: 's20', label: '20d', stroke: 'rgb(56 189 248)', width: 1, dash: '4 3' },
] as const;

const fmtPx = (x: number) =>
  x >= 1000 ? x.toLocaleString('en-US', { maximumFractionDigits: 0 }) : x >= 10 ? x.toFixed(1) : x.toPrecision(3);
const monthDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' });

export function PhaseChart({ series, className = '' }: { series: PhaseSeries; className?: string }) {
  const n = series.c.length;
  if (n < 2) return null;
  const vals = [...series.c, ...series.s20, ...series.s50, ...series.s200].filter((v): v is number => v != null && v > 0);
  const lo = Math.log(Math.min(...vals)), hi = Math.log(Math.max(...vals));
  const pad = (hi - lo) * 0.06 || 0.01;
  const y0 = lo - pad, y1 = hi + pad;
  const plotH = H - STRIP - 4;
  const x = (i: number) => (i / (n - 1)) * W;
  const y = (v: number) => plotH - ((Math.log(v) - y0) / (y1 - y0)) * plotH;

  const path = (arr: Array<number | null>) => {
    let d = '', pen = false;
    arr.forEach((v, i) => {
      if (v == null || !(v > 0)) { pen = false; return; }
      d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
    });
    return d;
  };

  const runs = phaseRuns(series);
  const step = W / (n - 1);
  const last = series.c[n - 1];
  const maxC = Math.max(...series.c), minC = Math.min(...series.c);

  return (
    <figure className={className}>
      <div className="relative">
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block w-full h-44 sm:h-56" role="img"
          aria-label={`Price with 20, 50 and 200-day averages, shaded by trend phase, ${series.d[0]} to ${series.d[n - 1]}`}>
          {runs.map((r) => {
            const rx = Math.max(0, x(r.from) - step / 2), rw = Math.min(W, x(r.to) + step / 2) - rx;
            return (
              <g key={`${r.phase}-${r.from}`} className={PHASE_TEXT[r.phase]}>
                <title>{`${PHASE_LABEL[r.phase]}: ${series.d[r.from]} → ${series.d[r.to]}`}</title>
                <rect x={rx} y={0} width={rw} height={plotH} fill="currentColor" opacity={0.08} />
                <rect x={rx} y={H - STRIP} width={rw} height={STRIP} fill="currentColor" opacity={0.75} />
              </g>
            );
          })}
          {LINES.map((l) => (
            <path key={l.key} d={path(series[l.key])} fill="none" stroke={l.stroke} strokeWidth={l.width}
              strokeDasharray={l.dash} vectorEffect="non-scaling-stroke" opacity={0.9} />
          ))}
          <path d={path(series.c)} fill="none" stroke="rgb(var(--t-parchment))" strokeWidth={1.75} vectorEffect="non-scaling-stroke" />
        </svg>
        <span className="pointer-events-none absolute left-1 top-0.5 text-[10px] font-mono text-parchment/60 bg-black/60 rounded-sm px-0.5">{fmtPx(maxC)}</span>
        <span className="pointer-events-none absolute left-1 bottom-5 text-[10px] font-mono text-parchment/60 bg-black/60 rounded-sm px-0.5">{fmtPx(minC)}</span>
        <span className="pointer-events-none absolute right-1 top-0.5 text-[10px] font-mono text-parchment/85 bg-black/60 rounded-sm px-0.5">last {fmtPx(last)}</span>
      </div>
      <div className="flex justify-between text-[10px] font-mono text-parchment/40 mt-0.5">
        <span>{monthDay(series.d[0])}</span>
        <span>{monthDay(series.d[Math.floor(n / 2)])}</span>
        <span>{monthDay(series.d[n - 1])}</span>
      </div>
      <figcaption className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] font-mono text-parchment/55">
        <span className="flex items-center gap-1">
          <span className="inline-block w-3 h-[2px] bg-parchment" /> price
        </span>
        {[...LINES].reverse().map((l) => (
          <span key={l.key} className="flex items-center gap-1">
            <span className="inline-block w-3 h-[2px]" style={{ background: l.stroke }} /> {l.label}
          </span>
        ))}
        <span className="text-parchment/40">· log scale</span>
      </figcaption>
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] font-mono">
        <span className="text-parchment/40">shading = phase that day:</span>
        {PHASES.filter((p) => runs.some((r) => r.phase === p)).map((p) => (
          <span key={p} className={`flex items-center gap-1 ${PHASE_TEXT[p]}`}>
            <span className="inline-block w-2 h-2 rounded-sm bg-current opacity-75" /> {PHASE_LABEL[p]}
          </span>
        ))}
      </div>
    </figure>
  );
}
