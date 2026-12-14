import { isWalletJunto } from '../extract-wallets';
import { isWebhookJunto } from '../extract-webhooks';
import type { Mandate } from '../types';
import type { SignalFeed } from './types';
import { walletFeed } from './wallets';
import { webhookFeed } from './webhook';
import { juntoPostsFeed } from './junto-posts';

export type { SignalFeed, FeedContext, FeedResult, FeedKind } from './types';

/** Which feed a mandate trades from; null when nothing is plugged in. This is
 *  the only place the tick turns a junto into a source of ideas: a new kind of
 *  feed is a new file here, not another branch in tick.ts. */
export async function resolveFeed(mandate: Mandate): Promise<SignalFeed | null> {
  if (!mandate.junto_id) return null;
  if (await isWalletJunto(mandate.junto_id)) return walletFeed;
  if (await isWebhookJunto(mandate.junto_id)) return webhookFeed;
  return juntoPostsFeed;
}
