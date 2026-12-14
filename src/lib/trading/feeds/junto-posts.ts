import { loadJuntoSnapshot, extractSignals } from '../extract';
import type { SignalFeed } from './types';

/** myJunto as a feed: trade calls read out of what a junto's sources posted. */
export const juntoPostsFeed: SignalFeed = {
  kind: 'junto_posts',
  async load(mandate, ctx) {
    if (!mandate.junto_id) return { signals: [], reviewedIds: [], errors: [] };
    const snapshot = await loadJuntoSnapshot(mandate.junto_id, mandate.id);
    ctx.onReviewed?.(snapshot.tweetCount);
    const signals = await extractSignals(mandate, snapshot);
    return { signals, reviewedIds: snapshot.reviewedTwitterIds, errors: [] };
  },
};
