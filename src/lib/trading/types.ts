export interface Mandate {
  id: string;
  user_id: string;
  junto_id: string | null;
  name: string;
  guidelines: string;
  capital_allotted_usd: number;
  max_position_pct: number;
  daily_loss_limit_pct: number;
  allowed_tickers: string[] | null;
  blocked_tickers: string[] | null;
  broker: string;
  mode: 'paper' | 'live';
  alpaca_key_id: string | null;
  alpaca_secret: string | null;
  account_kind: 'byo_keys' | 'managed';
  alpaca_account_id: string | null;
  // Hyperliquid (broker='hyperliquid'): wallet address is enough to read +
  // suggest; the agent key (encrypted) is only needed to execute.
  hl_wallet_address: string | null;
  hl_agent_secret: string | null;
  // Leverage cap for HL orders — we set this before each order so positions
  // open at controlled leverage (NOT the asset's max), keeping liquidation
  // outside our stop. Default 3x.
  hl_max_leverage: number;
  // Stop distance (HL), % of margin. Profit lock (profit-lock.ts) derives the
  // fixed stop, arm level and trail from it; trailing_stop_exit_pct is only
  // used by the legacy trail (HL_PROFIT_LOCK=off).
  trailing_stop_pct: number | null;
  trailing_stop_exit_pct: number | null;
  // Autopilot (autopilot.ts)
  execution_mode: 'approval' | 'auto_exit' | 'full_auto';
  max_total_leverage: number | null;
  max_new_positions_per_day: number | null;
  coin_cooldown_hours: number | null;
  min_coin_volume_usd: number | null;
  max_entry_chase_pct: number | null;
  sizing_ref_notional_usd: number | null;
  day_start_equity: number | null;
  day_start_date: string | null;
  daily_loss_tripped_at: string | null;
  entries_paused_until: string | null;
  // 'take_all' = A/B sleeve: no LLM decide, no catch-ups; code gates only.
  decide_mode?: 'llm' | 'take_all' | null;
  // Pause new entries once equity < capital_allotted_usd × (1 − pct/100).
  max_drawdown_pct?: number | null;
  // Optional per-mandate Telegram chat for suggestions (group/channel id as
  // text; negative for groups). Falls back to the user's DM when null.
  telegram_chat_id: string | null;
  notify_blocked?: boolean;
  status: 'active' | 'paused' | 'archived';
  learnings: string | null;
  learnings_updated_at: string | null;
  use_learnings: boolean;
  style: string | null;

  // Portfolio risk settings (Phase 1)
}

export interface ExtractedSignal {
  ticker: string;
  direction: 'long' | 'short' | 'exit' | 'hold';
  conviction: 1 | 2 | 3 | 4 | 5;
  rationale: string;
  source_urls: string[];
}

export interface TradeDecision {
  ticker: string;
  side: 'long' | 'short';
  notional_usd: number;
  entry_thesis: string;
  invalidation: string;
  stop_pct: number;
  target_pct: number;
  expected_hold_days: number;
  source_urls: string[];
  conviction: number;
  sector?: string; // Phase 1 - basic sector label on proposals
}

export type TickWindow = 'open' | 'mid_morning' | 'midday' | 'mid_afternoon' | 'close';

export type AmendmentKind = 'stop_move' | 'target_move' | 'close';

export interface AmendmentDecision {
  trade_id: string;
  ticker: string;
  kind: AmendmentKind;
  new_value: number | null;
  rationale: string;
  source_urls: string[];
}

export type SignalDecision =
  | 'submitted'
  | 'skipped_guideline'
  | 'skipped_duplicate'
  | 'skipped_awaiting_approval'
  | 'skipped_market_closed'
  | 'user_skipped';
