// A feed is anything that hands the trading engine ideas. The engine only ever
// sees this shape: it doesn't know or care whether the ideas came from a
// myJunto source list, on-chain wallets or an outside screener.
import type { ExtractedSignal, Mandate, TickWindow } from '../types';

export type FeedKind = 'wallets' | 'webhook' | 'junto_posts';

export interface FeedContext {
  window: TickWindow;
  /** Tickers this mandate already holds or has orders out on. */
  ownTickers: Set<string>;
  /** Called as soon as the feed knows how many new items it looked at, so a
   *  failure later in the load still shows up in the tick log with a count. */
  onReviewed?: (count: number) => void;
}

export interface FeedResult {
  signals: ExtractedSignal[];
  /** Item ids to mark processed once the tick has acted on them. */
  reviewedIds: string[];
  /** Non-fatal problems: the feed still produced usable signals. */
  errors: string[];
}

export interface SignalFeed {
  kind: FeedKind;
  load(mandate: Mandate, ctx: FeedContext): Promise<FeedResult>;
}
