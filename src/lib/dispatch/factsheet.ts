// Turn a dispatch's markdown into the structured fields a one-page fact sheet needs.
// Deterministic (no LLM): dispatches follow a stable section layout. Anything missing
// degrades gracefully so every dispatch still gets a usable sheet.

export interface Factsheet {
  headline: string;
  takeaway: string | null;
  movers: Array<{ title: string; detail: string; via: string | null }>;
  bull: string | null;
  bear: string | null;
  watch: string | null;
  tickers: string[];
}

const clean = (s: string) =>
  s.replace(/\*\*|__|`/g, '').replace(/(^|[\s(])\*([^*]+)\*/g, '$1$2').replace(/\s+/g, ' ').trim();

export function trim(s: string, n: number): string {
  if (s.length <= n) return s;
  const cut = s.slice(0, n - 1);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > n * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,;:.—–-]+$/, '')}…`;
}

function sections(md: string): Map<string, string> {
  const out = new Map<string, string>();
  const parts = md.split(/^\*\*([^*\n]+)\*\*\s*$/m);
  // parts: [pre, name1, body1, name2, body2, ...]
  for (let i = 1; i < parts.length; i += 2) out.set(parts[i].trim().toLowerCase(), parts[i + 1] || '');
  return out;
}

function callout(body: string, tag: string): string | null {
  const m = new RegExp(`>\\s*\\[!${tag}\\]\\s*([^\\n]+)`, 'i').exec(body);
  return m ? clean(m[1]) : null;
}

export function buildFactsheet(input: { subject: string | null; content: string; tickers?: string[] | null }): Factsheet {
  const md = input.content || '';
  const secs = sections(md);
  const find = (...names: string[]) => {
    for (const [k, v] of secs) if (names.some((n) => k.includes(n))) return v;
    return '';
  };
  const signal = find('signal');
  const moving = find('moving', 'headline', 'key');
  const trade = find('tradecraft', 'outlook');

  let takeaway = callout(signal, 'IMPORTANT') || callout(md, 'IMPORTANT');
  if (!takeaway) {
    const para = signal.split(/\n\s*\n/).map((p) => clean(p)).find((p) => p && !p.startsWith('>'));
    if (para) takeaway = para.split(/(?<=[.!?])\s+/).slice(0, 2).join(' ');
  }

  const bullets = (moving || md).split('\n').filter((l) => /^\s*[-•]\s+/.test(l));
  const movers = bullets.slice(0, 6).map((l) => {
    const raw = l.replace(/^\s*[-•]\s+/, '');
    const via = /\(via\s+(@[\w]+)/i.exec(raw)?.[1] || null;
    const noVia = raw.replace(/\*?\(via[^)]*\)\*?/gi, '');
    const m = /^\*\*(.+?)\*\*\s*[—–-]?\s*(.*)$/.exec(noVia.trim());
    return { title: clean(m ? m[1] : noVia), detail: clean(m ? m[2] : ''), via };
  }).filter((m) => m.title);

  return {
    headline: clean(input.subject || ''),
    takeaway: takeaway ? clean(takeaway) : null,
    movers,
    bull: callout(trade || md, 'BULL'),
    bear: callout(trade || md, 'BEAR'),
    watch: callout(trade || md, 'WATCH'),
    tickers: (input.tickers || []).map((t) => String(t).toUpperCase()).slice(0, 8),
  };
}
