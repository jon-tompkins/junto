import { loadWebhookSignals } from '../extract-webhooks';
import type { SignalFeed } from './types';

/** Ideas posted in by an outside system (e.g. a screener). */
export const webhookFeed: SignalFeed = {
  kind: 'webhook',
  async load(mandate, ctx) {
    const ws = await loadWebhookSignals(mandate);
    ctx.onReviewed?.(ws.eventCount);
    return { signals: ws.signals, reviewedIds: ws.reviewedEventIds, errors: [] };
  },
};
