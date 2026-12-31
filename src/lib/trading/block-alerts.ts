// Telegram pings for notable blocked entries (Jon, Dec 31 2026) so he can
// monitor what the gates/engine are turning down. Opt-in: mandate.notify_blocked.
// Noise buckets (stale catch-ups, cooldowns, below-floor, daily cap) are skipped.
import { notifyMandate } from './autopilot';
import type { Mandate } from './types';

export const BLOCK_ALERT_MIN_CONVICTION = 3;
const NOISE = /catch-up stale|catch-up candidate|cooldown|below floor|daily entry cap|delisted|no_quote|below_min_notional|context unavailable/i;

export function blockAlertWorthy(reason: string, conviction: number | null | undefined): boolean {
  if ((Number(conviction) || 0) < BLOCK_ALERT_MIN_CONVICTION) return false;
  return !NOISE.test(reason);
}

export function blockLabel(reason: string): string {
  if (/past traders'/.test(reason)) return 'chase gate';
  if (/exposure cap/.test(reason)) return 'exposure cap';
  if (/tape|dead|stop would need|volume/.test(reason)) return 'tape gate';
  if (/^decide:/.test(reason)) return 'engine rejected';
  return 'gate';
}

export function formatBlockAlert(mandateName: string, s: { ticker: string; side: string; conviction: number | null | undefined }, reason: string, price?: number | null): string {
  const r = reason.replace(/^(gate|decide):\s*/, '').slice(0, 280);
  const px = price && price > 0 ? ` @ $${price < 1 ? price.toPrecision(4) : price.toLocaleString('en-US', { maximumFractionDigits: 2 })}` : '';
  return `🚫 Blocked (${blockLabel(reason)}) — ${mandateName}\n${s.ticker.toUpperCase()} ${s.side} · conv ${s.conviction ?? '?'}${px}\n${r}`;
}

export async function alertBlocked(mandate: Mandate, s: { ticker: string; side: string; conviction: number | null | undefined }, reason: string, price?: number | null): Promise<void> {
  if (!mandate.notify_blocked || !blockAlertWorthy(reason, s.conviction)) return;
  await notifyMandate(mandate, formatBlockAlert(mandate.name, s, reason, price)).catch(() => {});
}
