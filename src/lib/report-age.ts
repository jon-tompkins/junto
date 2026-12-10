// Research reports go stale fast: a months-old "Deep Dive" at the top of a ticker page makes
// the page look abandoned. Ticker pages show recent reports and collapse the rest behind a
// toggle, with an age label on each old row.

export const FRESH_DAYS = 30;
const DAY = 86_400_000;

export function splitByAge<T extends { date: string }>(rows: T[], now = Date.now(), freshDays = FRESH_DAYS): { fresh: T[]; old: T[] } {
  const fresh: T[] = [];
  const old: T[] = [];
  for (const r of rows) {
    const t = Date.parse(r.date);
    (Number.isFinite(t) && now - t <= freshDays * DAY ? fresh : old).push(r);
  }
  return { fresh, old };
}

/** "3 wk old", "8 mo old", "2 yr old". */
export function ageLabel(date: string, now = Date.now()): string {
  const t = Date.parse(date);
  if (!Number.isFinite(t)) return 'undated';
  const days = Math.max(0, Math.floor((now - t) / DAY));
  if (days < 60) return `${Math.max(1, Math.round(days / 7))} wk old`;
  if (days < 730) return `${Math.round(days / 30.44)} mo old`;
  return `${Math.floor(days / 365.25)} yr old`;
}
