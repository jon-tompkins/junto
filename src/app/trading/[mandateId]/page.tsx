'use client';

import { LOCK_RATIO } from '@/lib/trading/profit-lock';
import { useEffect, useMemo, useState, use } from 'react';
import { useSession } from 'next-auth/react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { TopNav } from '@/components/top-nav';
import { STYLE_OPTIONS } from '@/lib/trading/styles';
import ReactMarkdown from 'react-markdown';
import { PnlChart } from '@/components/pnl-chart';

interface Mandate {
  id: string;
  name: string;
  junto_id: string | null;
  junto_name: string | null;
  guidelines: string;
  capital_allotted_usd: number;
  max_position_pct: number;
  daily_loss_limit_pct: number;
  allowed_tickers: string[] | null;
  blocked_tickers: string[] | null;
  status: string;
  mode: string;
  broker: string;
  telegram_chat_id: string | null;
  pending_tg_chat_id: string | null;
  pending_tg_chat_title: string | null;
  pending_tg_requested_at: string | null;
  hl_wallet_address: string | null;
  hl_max_leverage: number | null;
  trailing_stop_pct: number | null;
  trailing_stop_exit_pct: number | null;
  execution_mode: 'approval' | 'auto_exit' | 'full_auto';
  max_total_leverage: number | null;
  max_new_positions_per_day: number | null;
  coin_cooldown_hours: number | null;
  min_coin_volume_usd: number | null;
  max_entry_chase_pct: number | null;
  sizing_ref_notional_usd: number | null;
  decide_mode?: 'llm' | 'take_all' | null;
  max_drawdown_pct?: number | null;
  daily_loss_tripped_at: string | null;
  hl_has_agent_key: boolean;
  hl_agent_status?: { agent: string | null; approved: boolean; validUntil: number | null; name: string | null; error?: string } | null;
  learnings: string | null;
  learnings_updated_at: string | null;
  use_learnings: boolean;
  style: string | null;
}

interface Trade {
  id: string;
  ticker: string;
  side: 'long' | 'short';
  qty: number;
  entry_price: number | null;
  exit_price: number | null;
  entry_at: string | null;
  exit_at: string | null;
  stop_price: number | null;
  target_price: number | null;
  status: string;
  realized_pnl_usd: number | null;
  leverage?: number | null;
  created_at: string;
}

interface Signal {
  id: string;
  ticker: string;
  direction: string | null;
  conviction: number | null;
  decision: string;
  decision_reason: string | null;
  tick_at: string;
}

// Display row for Recent signals: the log is append-only, so one idea can land
// as several rows. Catch-up writes a "candidate" row (stored as skipped_guideline,
// really "sent to decide") seconds before the outcome row, and back-to-back
// event ticks can log the same skip twice. Fold both so each idea reads once.
type SignalRow = Signal & { count: number; viaCatchUp: boolean };
const isCatchUpCandidate = (s: Signal) => /^catch-up candidate/i.test(s.decision_reason || '');
function collapseSignals(signals: Signal[]): SignalRow[] {
  const sorted = [...signals].sort((a, b) => Date.parse(b.tick_at) - Date.parse(a.tick_at));
  const out: SignalRow[] = [];
  const oldest = new Map<SignalRow, number>(); // oldest tick folded into each row
  for (const s of sorted) {
    const t = Date.parse(s.tick_at);
    if (isCatchUpCandidate(s)) {
      // Outcome rows are newer, so they're already in `out`.
      const outcome = out.find(r => !isCatchUpCandidate(r) && r.ticker === s.ticker && r.direction === s.direction
        && (oldest.get(r) ?? 0) - t >= 0 && (oldest.get(r) ?? 0) - t <= 10 * 60_000);
      if (outcome) { outcome.viaCatchUp = true; continue; }
    }
    const dup = out.find(r => r.ticker === s.ticker && r.direction === s.direction && r.decision === s.decision
      && r.decision_reason === s.decision_reason && r.conviction === s.conviction
      && (oldest.get(r) ?? 0) - t <= 2 * 60_000);
    if (dup) { dup.count += 1; oldest.set(dup, t); continue; }
    const row: SignalRow = { ...s, count: 1, viaCatchUp: false };
    oldest.set(row, t);
    out.push(row);
  }
  return out;
}
const signalDecisionLabel = (s: Signal) => (isCatchUpCandidate(s) ? 'sent to decide' : s.decision);

interface TickRun {
  id: string;
  window: string;
  tweets_reviewed: number;
  signals_extracted: number;
  decisions_made: number;
  trades_proposed: number;
  monitored_opened: number;
  monitored_closed: number;
  monitored_journaled: number;
  errors: string[];
  note: string | null;
  created_at: string;
}

function fmtUsd(n: number | null): string {
  if (n === null || n === undefined) return '—';
  const sign = n < 0 ? '-' : '';
  return `${sign}$${Math.abs(n).toFixed(2)}`;
}

// Single source of truth for P/L coloring across snapshot stats + tables so a
// gain is always the same green, a loss the same red, and an unknown value the
// neutral text colour (never a misleading green $0).
const PL_POS = 'rgb(var(--t-bull))';
const PL_NEG = 'rgb(var(--t-bear))';
const PL_NEUTRAL = 'rgb(var(--t-parchment))';
function plColor(n: number | null | undefined): string {
  if (n === null || n === undefined) return PL_NEUTRAL;
  return n >= 0 ? PL_POS : PL_NEG;
}

type DayPlPos = {
  qty?: number;
  side?: 'long' | 'short';
  current_price: number;
  unrealized_pl: number;
  unrealized_intraday_pl?: number;
  prev_day_px?: number | null;
};

// Day P/L per position. Alpaca supplies a real intraday number — trust it.
// Hyperliquid has no session/intraday concept, so we derive it: a position
// opened within the last 24h has only made its since-entry P/L today; an older
// hold's day move is the 24h price change (current vs prevDayPx). Returns null
// when we genuinely can't tell (rendered as "—" rather than a misleading $0).
function dayPlFor(pos: DayPlPos, entryAt: string | null | undefined): number | null {
  // HL is identified by a real prevDayPx number (Alpaca serializes it as null).
  // For Alpaca, trust the broker's real intraday number. NOTE: must check for a
  // positive number, not `!== undefined` — the API sends null for Alpaca, and
  // `null !== undefined` would misroute every Alpaca position into HL logic.
  const isHl = typeof pos.prev_day_px === 'number' && pos.prev_day_px > 0;
  if (!isHl) return pos.unrealized_intraday_pl ?? null;
  const heldUnder24h = entryAt && (Date.now() - new Date(entryAt).getTime() < 86_400_000);
  if (heldUnder24h) return pos.unrealized_pl ?? 0;
  if (pos.prev_day_px && pos.current_price) {
    const signedQty = (pos.side === 'short' ? -1 : 1) * (pos.qty || 0);
    return (pos.current_price - pos.prev_day_px) * signedQty;
  }
  return null;
}

export default function MandateDetailPage({ params }: { params: Promise<{ mandateId: string }> }) {
  const { mandateId } = use(params);
  const { status } = useSession();
  const router = useRouter();
  const [openTradeCount, setOpenTradeCount] = useState<number | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [mandate, setMandate] = useState<Mandate | null>(null);
  const [junto, setJunto] = useState<{
    id: string;
    name: string;
    is_public: boolean;
    description: string | null;
    is_owner: boolean;
    sources?: Array<{ id: string; handle_or_url: string; display_name: string | null; avatar_url: string | null; type: string }>;
  } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [broker, setBroker] = useState<{ account_kind: string; mode: string; broker: string; alpaca_account_id: string | null; alpaca_key_id_last4: string | null } | null>(null);
  const [trades, setTrades] = useState<Trade[]>([]);
  const [positions, setPositions] = useState<Record<string, {
    qty?: number;
    side?: 'long' | 'short';
    avg_entry_price?: number;
    current_price: number;
    unrealized_pl: number;
    unrealized_intraday_pl?: number;
    prev_day_px?: number | null;
    live_stop?: number | null;
    live_target?: number | null;
    has_stop?: boolean;
    has_target?: boolean;
  }>>({});
  const [agreement, setAgreement] = useState<Record<string, AgreeingSource[]>>({});
  // Asset trailing-performance reference closes (24h/1W/1Y ago) per ticker. Set
  // once from the initial load; the % is computed live against polled prices.
  const [perfRefs, setPerfRefs] = useState<Record<string, { d1: number | null; w1: number | null; y1: number | null }>>({});
  const [signals, setSignals] = useState<Signal[]>([]);
  const [ticks, setTicks] = useState<TickRun[]>([]);
  const signalRows = useMemo(() => collapseSignals(signals), [signals]);
  // Phones: signals list was ~8k px (2/3 of the page); show 15, expand on tap.
  const [showAllSignals, setShowAllSignals] = useState(false);
  const [loading, setLoading] = useState(true);
  const [plPct, setPlPct] = useState(false); // header P/L stats: false = $, true = % of cost basis
  const [editing, setEditing] = useState(false);
  const [draftGuidelines, setDraftGuidelines] = useState('');
  const [saving, setSaving] = useState(false);
  const [editingSettings, setEditingSettings] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [juntos, setJuntos] = useState<Array<{ id: string; name: string }>>([]);
  const [settingsDraft, setSettingsDraft] = useState({
    name: '',
    junto_id: '',
    capital_allotted_usd: '',
    max_position_pct: '',
    daily_loss_limit_pct: '',
    allowed_tickers: '',
    blocked_tickers: '',
    telegram_chat_id: '',
    hl_wallet_address: '',
    hl_max_leverage: '',
    trailing_stop_pct: '',
    trailing_stop_exit_pct: '',
    execution_mode: 'approval',
    max_total_leverage: '',
    max_new_positions_per_day: '',
    coin_cooldown_hours: '',
    min_coin_volume_usd: '',
    max_entry_chase_pct: '',
    sizing_ref_notional_usd: '',
    decide_mode: 'llm',
    max_drawdown_pct: '',
    hl_agent_secret: '',
    alpaca_key_id: '',
    alpaca_secret: '',
  });
  const [sendingTest, setSendingTest] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [protecting, setProtecting] = useState(false);
  const [protectResult, setProtectResult] = useState<string | null>(null);
  const [reconciling, setReconciling] = useState(false);
  const [reconcileResult, setReconcileResult] = useState<string | null>(null);
  const [account, setAccount] = useState<{ equity: number | null; cash: number | null }>({ equity: null, cash: null });
  const [perps, setPerps] = useState<PerpsSnapshot | null>(null);
  const [lastTickAt, setLastTickAt] = useState<string | null>(null);
  const [livePulse, setLivePulse] = useState(false);
  const [regenLearnings, setRegenLearnings] = useState(false);
  const [togglingLearnings, setTogglingLearnings] = useState(false);
  const [learningsOpen, setLearningsOpen] = useState(false);
  const [savingStyle, setSavingStyle] = useState(false);

  async function changeStyle(style: string | null) {
    setSavingStyle(true);
    setMandate(m => m ? { ...m, style } : m);
    try {
      const res = await fetch(`/api/admin/trading/mandates/${mandateId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ style }),
      });
      const data = await res.json();
      if (data.mandate) setMandate(m => m ? { ...m, style: data.mandate.style } : m);
    } finally {
      setSavingStyle(false);
    }
  }

  async function toggleUseLearnings(next: boolean) {
    setTogglingLearnings(true);
    setMandate(m => m ? { ...m, use_learnings: next } : m);
    try {
      const res = await fetch(`/api/admin/trading/mandates/${mandateId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ use_learnings: next }),
      });
      const data = await res.json();
      if (data.mandate) setMandate(m => m ? { ...m, use_learnings: data.mandate.use_learnings } : m);
    } finally {
      setTogglingLearnings(false);
    }
  }

  async function regenerateLearnings() {
    setRegenLearnings(true);
    try {
      const res = await fetch(`/api/admin/trading/mandates/${mandateId}/learnings`, { method: 'POST' });
      const data = await res.json();
      if (data.ok) {
        setMandate(m => m ? { ...m, learnings: data.learnings, learnings_updated_at: data.learnings_updated_at } : m);
      }
    } finally {
      setRegenLearnings(false);
    }
  }

  async function sendTestProposal() {
    const ticker = prompt('Ticker for test proposal (default SPY):', 'SPY')?.toUpperCase().trim() || 'SPY';
    setSendingTest(true);
    setTestResult(null);
    try {
      const res = await fetch('/api/admin/trading/test-proposal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mandate_id: mandateId, ticker }),
      });
      const data = await res.json();
      if (data.ok) {
        setTestResult(`Sent: ${data.qty} ${data.ticker} @ ~$${data.entryPrice?.toFixed(2)}. Check Telegram.`);
        fetch(`/api/admin/trading/mandates/${mandateId}`)
          .then(r => r.json())
          .then(d => { setTrades(d.trades || []); setPositions(d.positions || {}); setSignals(d.signals || []); setTicks(d.ticks || []); });
      } else {
        setTestResult(`Error: ${data.error || 'unknown'}`);
      }
    } catch (e: any) {
      setTestResult(`Error: ${e.message}`);
    } finally {
      setSendingTest(false);
    }
  }

  async function syncFromAlpaca() {
    setReconciling(true);
    setReconcileResult(null);
    try {
      const res = await fetch(`/api/admin/trading/mandates/${mandateId}/reconcile`, { method: 'POST' });
      const data = await res.json();
      if (data.results) {
        const counts: Record<string, number> = {};
        for (const r of data.results) counts[r.action] = (counts[r.action] || 0) + 1;
        const summary = Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ');
        const notable = data.results.filter((r: any) => r.action === 'untracked_position' || r.action === 'error');
        setReconcileResult(summary + (notable.length ? ` — ${notable.map((n: any) => `${n.ticker}: ${n.detail}`).join('; ')}` : ''));
        fetch(`/api/admin/trading/mandates/${mandateId}`)
          .then(r => r.json())
          .then(d => { setTrades(d.trades || []); setPositions(d.positions || {}); });
      } else {
        setReconcileResult(`Error: ${data.error || 'unknown'}`);
      }
    } catch (e: any) {
      setReconcileResult(`Error: ${e.message}`);
    } finally {
      setReconciling(false);
    }
  }

  async function reattachProtection() {
    if (!confirm('Re-attach GTC stop+target OCO for every open position whose protective legs have expired?')) return;
    setProtecting(true);
    setProtectResult(null);
    try {
      const res = await fetch(`/api/admin/trading/mandates/${mandateId}/protect`, { method: 'POST' });
      const data = await res.json();
      if (data.results) {
        const counts: Record<string, number> = {};
        for (const r of data.results) counts[r.action] = (counts[r.action] || 0) + 1;
        const summary = Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ');
        const errors = data.results.filter((r: any) => r.action === 'error');
        setProtectResult(summary + (errors.length ? ` — errors: ${errors.map((e: any) => `${e.ticker}: ${e.detail}`).join('; ')}` : ''));
      } else {
        setProtectResult(`Error: ${data.error || 'unknown'}`);
      }
    } catch (e: any) {
      setProtectResult(`Error: ${e.message}`);
    } finally {
      setProtecting(false);
    }
  }

  useEffect(() => {
    if (status === 'unauthenticated') { setLoading(false); return; }
    if (status !== 'authenticated') return;
    fetch(`/api/admin/trading/mandates/${mandateId}`)
      .then(r => r.json())
      .then(data => {
        setMandate(data.mandate);
        setJunto(data.junto || null);
        setBroker(data.broker || null);
        setTrades(data.trades || []);
        setOpenTradeCount(typeof data.open_trade_count === 'number' ? data.open_trade_count : null);
        setPositions(data.positions || {});
        setAgreement(data.agreement || {});
        setPerfRefs(data.perfRefs || {});
        setSignals(data.signals || []);
        setTicks(data.ticks || []);
        setDraftGuidelines(data.mandate?.guidelines || '');
        setAccount(data.account || { equity: null, cash: null });
      })
      .catch(() => {})
      .finally(() => setLoading(false));
    fetch('/api/juntos/public').then(r => r.ok ? r.json() : { juntos: [] }).then(j => setJuntos(j.juntos || [])).catch(() => {});
  }, [status, mandateId]);

  // Live polling — refresh positions + account every 15s while tab is visible.
  // Cheap endpoint (one Alpaca getAccount + getPositions, no DB joins).
  useEffect(() => {
    if (status !== 'authenticated') return;
    let cancelled = false;
    const poll = async () => {
      if (document.hidden) return;
      try {
        const res = await fetch(`/api/admin/trading/mandates/${mandateId}/live`);
        if (!res.ok) return;
        const data = await res.json();
        if (cancelled) return;
        setPositions(data.positions || {});
        setAccount(data.account || { equity: null, cash: null });
        setPerps(data.perps || null);
        setLastTickAt(data.fetched_at);
        setLivePulse(true);
        setTimeout(() => setLivePulse(false), 600);
      } catch {
        // network blip — retry next interval
      }
    };
    poll();
    const id = setInterval(poll, 15000);
    const onVis = () => { if (!document.hidden) poll(); };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      cancelled = true;
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [status, mandateId]);

  async function saveGuidelines() {
    setSaving(true);
    try {
      const res = await fetch(`/api/admin/trading/mandates/${mandateId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ guidelines: draftGuidelines }),
      });
      const data = await res.json();
      if (data.mandate) {
        setMandate(m => m ? { ...m, guidelines: data.mandate.guidelines } : m);
        setEditing(false);
      }
    } finally {
      setSaving(false);
    }
  }

  function openSettingsEditor() {
    if (!mandate) return;
    setSettingsDraft({
      name: mandate.name,
      junto_id: mandate.junto_id || '',
      capital_allotted_usd: String(mandate.capital_allotted_usd),
      max_position_pct: String(mandate.max_position_pct),
      daily_loss_limit_pct: String(mandate.daily_loss_limit_pct),
      allowed_tickers: (mandate.allowed_tickers || []).join(', '),
      blocked_tickers: (mandate.blocked_tickers || []).join(', '),
      telegram_chat_id: mandate.telegram_chat_id || '',
      hl_wallet_address: mandate.hl_wallet_address || '',
      hl_max_leverage: mandate.hl_max_leverage != null ? String(mandate.hl_max_leverage) : '3',
      trailing_stop_pct: mandate.trailing_stop_pct != null ? String(mandate.trailing_stop_pct) : '',
      trailing_stop_exit_pct: mandate.trailing_stop_exit_pct != null ? String(mandate.trailing_stop_exit_pct) : '',
      execution_mode: mandate.execution_mode || 'approval',
      max_total_leverage: mandate.max_total_leverage != null ? String(mandate.max_total_leverage) : '',
      max_new_positions_per_day: mandate.max_new_positions_per_day != null ? String(mandate.max_new_positions_per_day) : '',
      coin_cooldown_hours: mandate.coin_cooldown_hours != null ? String(mandate.coin_cooldown_hours) : '',
      min_coin_volume_usd: mandate.min_coin_volume_usd != null ? String(mandate.min_coin_volume_usd / 1e6) : '',
      max_entry_chase_pct: mandate.max_entry_chase_pct != null ? String(mandate.max_entry_chase_pct) : '',
      sizing_ref_notional_usd: mandate.sizing_ref_notional_usd != null ? String(mandate.sizing_ref_notional_usd / 1e3) : '',
      decide_mode: mandate.decide_mode || 'llm',
      max_drawdown_pct: mandate.max_drawdown_pct != null ? String(mandate.max_drawdown_pct) : '',
      hl_agent_secret: '',
      alpaca_key_id: '',
      alpaca_secret: '',
    });
    setEditingSettings(true);
  }

  async function saveSettings() {
    const parseTickers = (s: string) => {
      const arr = s.split(/[\s,]+/).map(t => t.trim().toUpperCase()).filter(Boolean);
      return arr.length ? arr : null;
    };
    setSavingSettings(true);
    try {
      // broker and mode are deliberately omitted — locked after creation.
      const payload: Record<string, unknown> = {
        name: settingsDraft.name.trim(),
        junto_id: settingsDraft.junto_id || null,
        capital_allotted_usd: Number(settingsDraft.capital_allotted_usd) || 0,
        max_position_pct: Number(settingsDraft.max_position_pct) || 0,
        daily_loss_limit_pct: Number(settingsDraft.daily_loss_limit_pct) || 0,
        allowed_tickers: parseTickers(settingsDraft.allowed_tickers),
        blocked_tickers: parseTickers(settingsDraft.blocked_tickers),
        telegram_chat_id: settingsDraft.telegram_chat_id.trim() || null,
      };
      if (mandate?.broker === 'hyperliquid') {
        payload.hl_wallet_address = settingsDraft.hl_wallet_address.trim();
        payload.hl_max_leverage = Number(settingsDraft.hl_max_leverage) || 3;
        payload.trailing_stop_pct = Number(settingsDraft.trailing_stop_pct) || null;
        payload.trailing_stop_exit_pct = Number(settingsDraft.trailing_stop_exit_pct) || null;
        payload.execution_mode = settingsDraft.execution_mode;
        payload.max_total_leverage = Number(settingsDraft.max_total_leverage) || null;
        payload.max_new_positions_per_day = Number(settingsDraft.max_new_positions_per_day) || null;
        payload.coin_cooldown_hours = Number(settingsDraft.coin_cooldown_hours) || null;
        payload.min_coin_volume_usd = Number(settingsDraft.min_coin_volume_usd) ? Number(settingsDraft.min_coin_volume_usd) * 1e6 : null;
        payload.max_entry_chase_pct = Number(settingsDraft.max_entry_chase_pct) || null;
        payload.sizing_ref_notional_usd = Number(settingsDraft.sizing_ref_notional_usd) ? Number(settingsDraft.sizing_ref_notional_usd) * 1e3 : null;
        payload.decide_mode = settingsDraft.decide_mode;
        payload.max_drawdown_pct = Number(settingsDraft.max_drawdown_pct) || null;
        // Only send the agent key when the user typed a new one (blank = keep existing).
        if (settingsDraft.hl_agent_secret.trim()) payload.hl_agent_secret = settingsDraft.hl_agent_secret.trim();
      } else if (broker?.account_kind === 'byo_keys') {
        if (mandate?.mode === 'paper') {
          payload.execution_mode = settingsDraft.execution_mode;
          payload.max_new_positions_per_day = Number(settingsDraft.max_new_positions_per_day) || null;
        }
        // Alpaca BYO keys — only send when typed (blank = keep current pair).
        if (settingsDraft.alpaca_key_id.trim()) payload.alpaca_key_id = settingsDraft.alpaca_key_id.trim();
        if (settingsDraft.alpaca_secret.trim()) payload.alpaca_secret = settingsDraft.alpaca_secret.trim();
      }
      const res = await fetch(`/api/admin/trading/mandates/${mandateId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (data.mandate) {
        setMandate(m => m ? { ...m, ...data.mandate } : data.mandate);
        setEditingSettings(false);
      } else if (data.error) {
        window.alert(data.error);
      }
    } finally {
      setSavingSettings(false);
    }
  }

  async function resolveBinding(confirm: boolean) {
    setSavingSettings(true);
    try {
      const res = await fetch(`/api/admin/trading/mandates/${mandateId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(confirm ? { confirm_binding: true } : { reject_binding: true }),
      });
      const data = await res.json();
      if (data.mandate) setMandate(m => m ? { ...m, ...data.mandate } : data.mandate);
    } finally {
      setSavingSettings(false);
    }
  }

  async function deleteMandate() {
    if (!mandate) return;
    if (!window.confirm(`Delete "${mandate.name}"? This permanently removes the mandate and its trade history, signals and tick logs. This cannot be undone.`)) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/admin/trading/mandates/${mandateId}`, { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (res.ok) { router.push('/trading'); return; }
      window.alert(data.error || 'Delete failed');
      if (typeof data.open_trade_count === 'number') setOpenTradeCount(data.open_trade_count);
    } finally {
      setDeleting(false);
    }
  }

  async function changeStatus(s: 'active' | 'paused' | 'archived') {
    const res = await fetch(`/api/admin/trading/mandates/${mandateId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: s }),
    });
    const data = await res.json();
    if (data.mandate) setMandate(m => m ? { ...m, status: data.mandate.status } : m);
  }

  if (loading || status === 'loading') {
    return (
      <main className="min-h-screen bg-ink text-parchment">
        <TopNav />
        <div className="max-w-6xl mx-auto px-6 py-12 text-parchment/60">Loading…</div>
      </main>
    );
  }

  if (!mandate) {
    return (
      <main className="min-h-screen bg-ink text-parchment">
        <TopNav />
        <div className="max-w-6xl mx-auto px-6 py-12">
          <h1 className="text-xl font-medium text-parchment mb-2">Mandate not found</h1>
          <p className="text-sm text-parchment/60 mb-6">
            {status === 'unauthenticated'
              ? 'Sign in to view your mandates.'
              : 'This mandate doesn’t exist, or it belongs to a different account.'}
          </p>
          <Link href={status === 'unauthenticated' ? '/login?callbackUrl=/trading' : '/trading'} className="text-sm text-brass hover:underline">
            {status === 'unauthenticated' ? 'Sign in →' : '← Back to mandates'}
          </Link>
        </div>
      </main>
    );
  }

  const pendingTrades = trades.filter(t => t.status === 'pending' || t.status === 'submitted');
  const closedTrades = trades.filter(t => t.status === 'closed');
  // Alpaca is the source of truth for what's actually held. Open rows are
  // exactly the broker positions; we join the matching DB trade by ticker
  // for stop/target levels and the trade-detail link when present.
  const dbOpenByTicker = new Map<string, Trade>();
  for (const t of trades) {
    if (t.status === 'open') dbOpenByTicker.set(t.ticker.toUpperCase(), t);
  }
  const openRows = Object.entries(positions).map(([ticker, pos]) => ({
    ticker,
    pos,
    trade: dbOpenByTicker.get(ticker) || null,
  }));
  const totalUnrealized = Object.values(positions).reduce((sum, p) => sum + (p.unrealized_pl || 0), 0);
  const totalDayPl = openRows.reduce((sum, { pos, trade }) => sum + (dayPlFor(pos, trade?.entry_at) ?? 0), 0);
  const realizedTotal = closedTrades.reduce((sum, t) => sum + (Number(t.realized_pnl_usd) || 0), 0);
  // Cost bases for the $/% P/L toggle. Open = qty×avg entry of live positions;
  // closed = qty×entry of closed trades. Used only as the % denominator.
  const openCostBasis = Object.values(positions).reduce((s, p) => s + Math.abs((p.qty || 0) * (p.avg_entry_price || 0)), 0);
  const isPerps = mandate.broker === 'hyperliquid';
  const closedCostBasis = closedTrades.reduce((s, t) => {
    const notional = Math.abs((Number(t.qty) || 0) * (Number(t.entry_price) || 0));
    return s + (isPerps ? notional / tradeLeverage(t, mandate) : notional);
  }, 0);
  // Render a P/L stat as $ or as % of the given cost basis, honoring the header toggle.
  const plStat = (usd: number, basis: number): string => {
    if (!plPct) return fmtUsd(usd);
    if (!basis) return '—';
    const pct = (usd / basis) * 100;
    return `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`;
  };
  const positionEquity = Object.values(positions).reduce((sum, p) => sum + ((p.qty || 0) * (p.current_price || 0)), 0);
  const cashPct = account.equity && account.equity > 0 && account.cash != null
    ? (account.cash / account.equity) * 100
    : null;

  return (
    <main className="min-h-screen bg-ink text-parchment">
      <TopNav />
      <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6 sm:py-10">
        <Link href="/trading" className="text-xs text-parchment/60 hover:text-parchment">← All mandates</Link>

        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 mt-3 mb-6 sm:mb-8">
          <div className="min-w-0">
            <div className="flex items-center gap-3 flex-wrap">
              <h1 className="text-2xl sm:text-3xl font-bold font-[var(--font-oswald)] uppercase tracking-wide break-words">{mandate.name}</h1>
              <span className={`px-2 py-0.5 text-xs rounded font-mono tracking-wider whitespace-nowrap ${mandate.mode === 'live' ? 'bg-bear/20 text-bear border border-bear/40' : 'bg-bull/20 text-bull border border-bull/40'}`}>{mandate.mode?.toUpperCase() || 'PAPER'}</span>
            </div>
            <p className="text-sm text-parchment/60 mt-1">
              {mandate.junto_name || 'no junto'} · {mandate.mode} · {fmtUsd(mandate.capital_allotted_usd)} · {mandate.max_position_pct}% max position
            </p>
          </div>
          <div className="flex gap-2 items-center flex-wrap sm:justify-end shrink-0">
            <button
              onClick={sendTestProposal}
              disabled={sendingTest}
              className="px-2 py-1 rounded text-xs font-[var(--font-oswald)] uppercase tracking-wide bg-surface border border-brass/28 text-brass hover:text-parchment disabled:opacity-50"
            >{sendingTest ? 'Sending…' : 'Test proposal'}</button>
            <button
              onClick={syncFromAlpaca}
              disabled={reconciling}
              title="Pull live qty + stop/target from Alpaca and overwrite drifted DB values"
              className="px-2 py-1 rounded text-xs font-[var(--font-oswald)] uppercase tracking-wide bg-surface border border-brass/28 text-brass hover:text-parchment disabled:opacity-50"
            >{reconciling ? 'Syncing…' : `Sync from ${mandate.broker === 'hyperliquid' ? 'HL' : 'Alpaca'}`}</button>
            <button
              onClick={reattachProtection}
              disabled={protecting}
              title="Re-attach GTC stop+target for any naked position whose bracket day-legs expired"
              className="px-2 py-1 rounded text-xs font-[var(--font-oswald)] uppercase tracking-wide bg-surface border border-bear/40 text-bear hover:bg-bear/10 disabled:opacity-50"
            >{protecting ? 'Protecting…' : 'Re-attach stops'}</button>
            {(['active', 'paused', 'archived'] as const).map(s => (
              <button
                key={s}
                onClick={() => changeStatus(s)}
                className={`px-2 py-1 rounded text-xs font-[var(--font-oswald)] uppercase tracking-wide transition ${
                  mandate.status === s ? 'bg-brass text-ink' : 'bg-surface border border-brass/28 text-parchment/50 hover:text-parchment'
                }`}
              >{s}</button>
            ))}
            <button
              onClick={deleteMandate}
              disabled={deleting || openTradeCount === null || openTradeCount > 0}
              title={openTradeCount === null ? 'Checking open trades…' : openTradeCount > 0 ? `Close or cancel the ${openTradeCount} open trade${openTradeCount === 1 ? '' : 's'} to enable delete` : 'Permanently delete this mandate'}
              className="px-2 py-1 rounded text-xs font-[var(--font-oswald)] uppercase tracking-wide bg-surface border border-bear/40 text-bear hover:bg-bear/10 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-surface"
            >{deleting ? 'Deleting…' : 'Delete'}</button>
          </div>
        </div>

        {testResult && (
          <div className="mb-4 px-3 py-2 rounded text-xs bg-surface border border-brass/28 text-parchment/70">{testResult}</div>
        )}
        {protectResult && (
          <div className="mb-4 px-3 py-2 rounded text-xs bg-surface border border-brass/28 text-parchment/70">{protectResult}</div>
        )}
        {reconcileResult && (
          <div className="mb-4 px-3 py-2 rounded text-xs bg-surface border border-brass/28 text-parchment/70">{reconcileResult}</div>
        )}

        <div className="bg-surface border border-brass/28 rounded p-4 sm:p-5 mb-6">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <div className="text-[10px] uppercase tracking-wider text-parchment/60 font-[var(--font-oswald)]">
                Live snapshot
              </div>
              <button
                type="button"
                onClick={() => setPlPct(v => !v)}
                title="Toggle P/L stats between dollars and percent of cost basis"
                className="text-[10px] font-mono px-1.5 py-0.5 rounded border border-brass/28 text-parchment/60 hover:text-parchment transition"
              >{plPct ? '%' : '$'}</button>
            </div>
            <div className="flex items-center gap-1.5 text-[10px] text-parchment/60 font-mono">
              <span
                className="inline-block w-1.5 h-1.5 rounded-full transition-all"
                style={{
                  background: livePulse ? 'rgb(var(--t-bull))' : 'rgba(62,207,106,0.45)',
                  boxShadow: livePulse ? '0 0 6px rgb(var(--t-bull))' : 'none',
                }}
              />
              {lastTickAt
                ? `live · ${new Date(lastTickAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
                : 'live'}
            </div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
            {isPerps ? (
              <>
                {/* Perps: account value is the collateral; position "equity" would be notional */}
                <SnapStat
                  label="Account value"
                  value={perps ? fmtUsd(perps.collateral) : '—'}
                  sub={`capital ${fmtUsd(mandate.capital_allotted_usd)}`}
                />
                <SnapStat
                  label="Free collateral"
                  value={perps ? fmtUsd(perps.free_collateral) : '—'}
                  sub={perps && perps.collateral > 0 ? `${((perps.free_collateral / perps.collateral) * 100).toFixed(0)}% of account` : undefined}
                />
              </>
            ) : (
              <>
                <SnapStat
                  label="Equity"
                  value={openRows.length === 0 ? '—' : fmtUsd(positionEquity)}
                  sub={account.equity != null ? `acct ${fmtUsd(account.equity)}` : `capital ${fmtUsd(mandate.capital_allotted_usd)}`}
                />
                <SnapStat
                  label="Cash"
                  value={account.cash == null ? '—' : fmtUsd(account.cash)}
                  sub={cashPct == null ? undefined : `${cashPct.toFixed(1)}% of equity`}
                />
              </>
            )}
            <SnapStat
              label="Day P/L"
              value={openRows.length === 0 ? '—' : fmtUsd(totalDayPl)}
              accent={openRows.length === 0 ? PL_NEUTRAL : plColor(totalDayPl)}
            />
            <SnapStat
              label="Unrealized"
              value={plStat(totalUnrealized, openCostBasis)}
              accent={plColor(totalUnrealized)}
            />
            <SnapStat
              label="Realized"
              value={plStat(realizedTotal, closedCostBasis)}
              accent={plColor(realizedTotal)}
            />
            <SnapStat
              label="Total P/L"
              value={plStat(totalUnrealized + realizedTotal, openCostBasis + closedCostBasis)}
              accent={plColor(totalUnrealized + realizedTotal)}
            />
          </div>
        </div>

        {isPerps && <PerpsPanel perps={perps} mandate={mandate} tradeIdByCoin={Object.fromEntries([...dbOpenByTicker].map(([k, t]) => [k, t.id]))} />}
        <PnlChart mandateId={mandateId} />

        {(() => {
          const awaitingApproval = trades.filter(t => t.status === 'pending');
          const awaitingFill = trades.filter(t => t.status === 'submitted');
          return (
            <>
              {awaitingApproval.length > 0 && (
                <div className="bg-brass/10 border border-brass/50 rounded p-4 mb-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-brass mb-0.5">
                      {awaitingApproval.length} trade{awaitingApproval.length === 1 ? '' : 's'} awaiting approval
                    </div>
                    <p className="text-xs text-parchment/60 truncate">
                      {awaitingApproval.map(t => `${t.ticker}`).join(', ')}
                    </p>
                  </div>
                  <div className="flex gap-2 flex-wrap shrink-0">
                    {awaitingApproval.slice(0, 3).map(t => (
                      <Link
                        key={t.id}
                        href={`/trading/trades/${t.id}`}
                        className="px-3 py-1.5 rounded text-xs font-[var(--font-oswald)] uppercase tracking-wide bg-brass text-ink hover:bg-brasslit"
                      >
                        Review {t.ticker} →
                      </Link>
                    ))}
                  </div>
                </div>
              )}
              {awaitingFill.length > 0 && (
                <div className="bg-brass/5 border border-brass/25 rounded p-4 mb-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="inline-block w-4 h-4 border-2 border-brass border-t-transparent rounded-full animate-spin shrink-0" />
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-brass/80 mb-0.5">
                        {awaitingFill.length} order{awaitingFill.length === 1 ? '' : 's'} submitted — confirming fill
                      </div>
                      <p className="text-xs text-parchment/60 truncate">
                        {awaitingFill.map(t => `${t.ticker}`).join(', ')}
                      </p>
                    </div>
                  </div>
                  <div className="flex gap-2 flex-wrap shrink-0">
                    {awaitingFill.slice(0, 3).map(t => (
                      <Link
                        key={t.id}
                        href={`/trading/trades/${t.id}`}
                        className="px-3 py-1.5 rounded text-xs font-[var(--font-oswald)] uppercase tracking-wide border border-brass/40 text-brass hover:bg-brass/10"
                      >
                        {t.ticker} →
                      </Link>
                    ))}
                  </div>
                </div>
              )}
            </>
          );
        })()}

        {/* Settings (collapsible — rolls up junto, account, mandate config, guidelines) */}
        <div className="bg-surface border border-brass/28 rounded mb-6">
          <button
            onClick={() => setSettingsOpen(o => !o)}
            className="w-full flex items-center justify-between px-5 py-4 text-left hover:bg-brass/4"
          >
            <div className="flex items-center gap-3">
              <span className="text-sm uppercase tracking-wider text-parchment/60 font-[var(--font-oswald)]">Settings</span>
              <span className="text-xs text-parchment/55 font-mono">
                {mandate.mode} · {fmtUsd(mandate.capital_allotted_usd)} · {mandate.max_position_pct}% max · {junto?.sources?.length ?? 0} sources
              </span>
            </div>
            <span className="text-parchment/60 text-xs">{settingsOpen ? '▾' : '▸'}</span>
          </button>

          {settingsOpen && (
            <div className="px-5 pb-5 border-t border-brass/18 pt-5 space-y-6">
              {/* Junto + tracked sources */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-xs uppercase tracking-wider text-parchment/60 font-[var(--font-oswald)]">Junto</h3>
                  {junto && (
                    <div className="flex gap-3 text-xs">
                      <Link href={`/junto/${junto.id}`} className="text-brass hover:underline">View</Link>
                      {junto.is_owner && (
                        <Link href={`/junto/${junto.id}/edit`} className="text-brass hover:underline">Edit</Link>
                      )}
                    </div>
                  )}
                </div>
                {junto ? (
                  <>
                    <div className="text-base font-bold text-parchment mb-1">{junto.name}</div>
                    <div className="text-xs text-parchment/60 mb-2">
                      {junto.is_public ? 'Public' : 'Private'}
                      {junto.is_owner ? ' · you own this' : ''}
                    </div>
                    {junto.description && (
                      <p className="text-xs text-parchment/60 line-clamp-3 mb-3">{junto.description}</p>
                    )}
                    <div className="mt-2">
                      <div className="text-[10px] uppercase tracking-wider text-parchment/60 font-[var(--font-oswald)] mb-2">
                        Tracking · {junto.sources?.length ?? 0}
                      </div>
                      {junto.sources && junto.sources.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                          {junto.sources.map(s => (
                            <span
                              key={s.id}
                              className="inline-flex items-center gap-1.5 px-2 py-1 rounded bg-ink border border-brass/18 text-xs font-mono text-parchment/75"
                              title={s.handle_or_url}
                            >
                              {s.avatar_url && (
                                /* eslint-disable-next-line @next/next/no-img-element */
                                <img src={s.avatar_url} alt="" className="w-3.5 h-3.5 rounded-full" />
                              )}
                              <span>{s.display_name || s.handle_or_url}</span>
                              <span className="text-parchment/45">{s.type}</span>
                            </span>
                          ))}
                        </div>
                      ) : (
                        <p className="text-xs text-parchment/45">No sources attached to this junto.</p>
                      )}
                    </div>
                  </>
                ) : (
                  <p className="text-sm text-parchment/45">No junto attached.</p>
                )}
              </div>

              {/* Account */}
              <div>
                <h3 className="text-xs uppercase tracking-wider text-parchment/60 font-[var(--font-oswald)] mb-2">Account</h3>
                {broker ? (
                  <>
                    <div className="text-base font-bold text-parchment mb-1">
                      {broker.account_kind === 'managed' ? 'Managed (MyJunto)' : 'BYO Alpaca keys'}
                    </div>
                    <div className="text-xs text-parchment/60 mb-2">{broker.broker} · {broker.mode}</div>
                    <div className="text-xs text-parchment/60 font-mono break-all">
                      {broker.account_kind === 'managed'
                        ? (broker.alpaca_account_id ? `acct ${broker.alpaca_account_id}` : '(no account id)')
                        : (broker.alpaca_key_id_last4 ? `key …${broker.alpaca_key_id_last4}` : '(no key)')}
                    </div>
                    {broker.account_kind === 'managed' && (
                      <Link href="/account/open" className="inline-block mt-2 text-xs text-brass hover:underline">
                        Manage account →
                      </Link>
                    )}
                  </>
                ) : (
                  <p className="text-sm text-parchment/45">No broker info.</p>
                )}
              </div>

              {/* Pending Telegram bind — requested via /bind <id> in a group */}
              {mandate.pending_tg_chat_id && (
                <div className="rounded-lg border border-brass/40 bg-brass/10 p-3 text-sm">
                  <div className="font-[var(--font-oswald)] text-brass mb-1">🔗 Telegram bind requested</div>
                  <p className="text-parchment/70">
                    Route this mandate&apos;s cards to{' '}
                    <span className="font-semibold">{mandate.pending_tg_chat_title || `chat ${mandate.pending_tg_chat_id}`}</span>{' '}
                    (<span className="font-mono text-xs">{mandate.pending_tg_chat_id}</span>)?
                  </p>
                  <div className="flex gap-2 mt-2">
                    <button onClick={() => resolveBinding(true)} disabled={savingSettings} className="text-xs px-3 py-1 rounded bg-brass text-ink font-semibold disabled:opacity-50">Confirm bind</button>
                    <button onClick={() => resolveBinding(false)} disabled={savingSettings} className="text-xs px-3 py-1 rounded border border-parchment/25 text-parchment/60 disabled:opacity-50">Reject</button>
                  </div>
                </div>
              )}

              {/* Mandate config — grouped by purpose */}
              <div>
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-xs uppercase tracking-wider text-parchment/60 font-[var(--font-oswald)]">Mandate</h3>
                  {!editingSettings ? (
                    <button onClick={openSettingsEditor} className="text-xs text-brass hover:underline">Edit</button>
                  ) : (
                    <div className="flex gap-2">
                      <button onClick={() => setEditingSettings(false)} className="text-xs text-parchment/60">Cancel</button>
                      <button onClick={saveSettings} disabled={savingSettings} className="text-xs text-brass">{savingSettings ? 'Saving…' : 'Save'}</button>
                    </div>
                  )}
                </div>
                {(() => {
                  const isHl = mandate.broker === 'hyperliquid';
                  const d = settingsDraft;
                  const set = (k: string, v: string) => setSettingsDraft({ ...settingsDraft, [k]: v } as typeof settingsDraft);
                  const num = (label: string, k: keyof typeof settingsDraft, ph?: string, extra: Record<string, number> = {}) => (
                    <SettingField label={label}>
                      <input type="number" {...extra} value={d[k] as string} placeholder={ph} onChange={e => set(k as string, e.target.value)} className={settingInputCls} />
                    </SettingField>
                  );
                  const txt = (label: string, k: keyof typeof settingsDraft, ph?: string) => (
                    <SettingField label={label}>
                      <input value={d[k] as string} placeholder={ph} onChange={e => set(k as string, e.target.value)} className={settingInputCls} />
                    </SettingField>
                  );
                  const modeLabel = { approval: 'Approval — every entry & exit needs a tap', auto_exit: 'Auto-exit — closes automatic, entries need approval', full_auto: 'Full auto — entries & exits automatic' }[mandate.execution_mode || 'approval'];
                  const trailOn = !!mandate.trailing_stop_pct;
                  const lev = mandate.hl_max_leverage || 1;
                  const maxMargin = (mandate.capital_allotted_usd * mandate.max_position_pct) / 100;
                  return (
                    <div className="space-y-3">
                      {editingSettings && (
                        <p className="text-[11px] text-parchment/45">
                          Broker (<span className="font-mono">{mandate.broker || 'alpaca'}</span>) and network (<span className="font-mono">{mandate.mode === 'live' ? 'mainnet/live' : 'testnet/paper'}</span>) are fixed at creation. To route cards to a Telegram group, add the bot and send{' '}
                          <code className="font-mono text-parchment/55">/bind {String(mandate.id).slice(0, 8)}</code> there, then confirm here.
                        </p>
                      )}

                      <SettingGroup title="General">
                        {!editingSettings ? (
                          <>
                            <SettingRow label="Name" value={mandate.name} />
                            <SettingRow label="Status" value={mandate.status} />
                            <SettingRow label="Broker · network" value={`${mandate.broker || 'alpaca'} · ${mandate.mode === 'live' ? 'mainnet live' : 'testnet paper'}`} />
                          </>
                        ) : (
                          <>
                            {txt('Name', 'name')}
                            <SettingField label="Junto">
                              <select value={d.junto_id} onChange={e => set('junto_id', e.target.value)} className={settingInputCls}>
                                <option value="">— none —</option>
                                {juntos.map(j => <option key={j.id} value={j.id}>{j.name}</option>)}
                              </select>
                            </SettingField>
                          </>
                        )}
                      </SettingGroup>

                      <SettingGroup title="Capital & sizing" hint={!editingSettings ? `Largest single position = ${fmtUsd(maxMargin)} margin${isHl ? ` (≈ ${fmtUsd(maxMargin * lev)} notional at ${lev}x)` : ''}.` : 'Position size = capital × max position %, scaled by conviction and (HL) copied-trader size.'}>
                        {!editingSettings ? (
                          <>
                            <SettingRow label="Capital" value={fmtUsd(mandate.capital_allotted_usd)} />
                            <SettingRow label="Max position" value={`${mandate.max_position_pct}%`} />
                            {isHl && <SettingRow label="Max leverage" value={`${lev}x`} />}
                            {isHl && <SettingRow label="Full size at copied $" value={`$${((mandate.sizing_ref_notional_usd ?? 0) / 1e3).toFixed(0)}k (√ scaled)`} />}
                          </>
                        ) : (
                          <>
                            {num('Capital (USD)', 'capital_allotted_usd')}
                            {num('Max position %', 'max_position_pct')}
                            {isHl && num('Max leverage (x)', 'hl_max_leverage', undefined, { min: 1, max: 20 })}
                            {isHl && num('√ sizing: full size at copied $ (k)', 'sizing_ref_notional_usd', '1000', { min: 0 })}
                          </>
                        )}
                      </SettingGroup>

                      <SettingGroup title="Risk limits" hint="Hard stops on how much can be lost or deployed.">
                        {!editingSettings ? (
                          <>
                            <SettingRow label="Daily loss limit" value={`${mandate.daily_loss_limit_pct}%${isHl ? ` → pauses new entries ${10}h` : ''}`} />
                            {isHl && <SettingRow label="Max total exposure" value={`${mandate.max_total_leverage ?? '—'}x equity`} />}
                            {isHl && <SettingRow label="New positions / day" value={String(mandate.max_new_positions_per_day ?? '∞')} />}
                            {!isHl && mandate.mode === 'paper' && mandate.execution_mode === 'full_auto' && <SettingRow label="Auto entries / day" value={String(mandate.max_new_positions_per_day || 3)} />}
                            {isHl && <SettingRow label="Per-coin cooldown" value={`${mandate.coin_cooldown_hours ?? 0}h`} />}
                            {isHl && <SettingRow label="Max drawdown (entries off)" value={mandate.max_drawdown_pct ? `${mandate.max_drawdown_pct}% below allotted` : '—'} />}
                          </>
                        ) : (
                          <>
                            {num('Daily loss limit %', 'daily_loss_limit_pct')}
                            {isHl && num('Max total exposure (x equity)', 'max_total_leverage', '3', { min: 0.5, step: 0.5 })}
                            {(isHl || mandate.mode === 'paper') && num('Max new positions / day', 'max_new_positions_per_day', isHl ? '6' : '3', { min: 0 })}
                            {isHl && num('Coin cooldown (hours)', 'coin_cooldown_hours', '12', { min: 0 })}
                            {isHl && num('Max drawdown % (pauses entries)', 'max_drawdown_pct', '30', { min: 0 })}
                          </>
                        )}
                      </SettingGroup>

                      <SettingGroup title="Entry filters" hint="What the mandate is allowed to open.">
                        {!editingSettings ? (
                          <>
                            {isHl && <SettingRow label="Min 24h volume" value={`$${((mandate.min_coin_volume_usd ?? 0) / 1e6).toFixed(0)}M`} />}
                            {isHl && <SettingRow label="Max chase past entry" value={`${mandate.max_entry_chase_pct ?? '—'}%`} />}
                            {isHl && <SettingRow label="Entry decisions" value={mandate.decide_mode === 'take_all' ? 'Take-all — every roster signal that clears the gates (A/B sleeve)' : 'AI-filtered'} wide />}
                            <SettingRow label="Allowed tickers" value={mandate.allowed_tickers?.length ? mandate.allowed_tickers.join(', ') : '— any —'} wide />
                            <SettingRow label="Blocked tickers" value={mandate.blocked_tickers?.length ? mandate.blocked_tickers.join(', ') : '— none —'} wide />
                          </>
                        ) : (
                          <>
                            {isHl && num('Min coin 24h volume ($M)', 'min_coin_volume_usd', '5', { min: 0 })}
                            {isHl && num("Max chase past traders' entry (%)", 'max_entry_chase_pct', '2', { min: 0, step: 0.5 })}
                            {isHl && (
                              <SettingField label="Entry decisions">
                                <select value={d.decide_mode} onChange={e => set('decide_mode', e.target.value)} className={settingInputCls}>
                                  <option value="llm">AI-filtered</option>
                                  <option value="take_all">Take-all (A/B sleeve)</option>
                                </select>
                              </SettingField>
                            )}
                            {txt('Allowed tickers (comma-sep, blank = any)', 'allowed_tickers', 'AAPL, MSFT, NVDA')}
                            {txt('Blocked tickers (comma-sep)', 'blocked_tickers', 'TSLA, GME')}
                          </>
                        )}
                      </SettingGroup>

                      {isHl && (
                        <SettingGroup title="Exits" hint="A stop from entry, then a trailing stop that locks in profit once the trade has run. No take-profit.">
                          {!editingSettings ? (
                            <>
                              <SettingRow label="Stop" value={trailOn ? `${mandate.trailing_stop_pct}% of margin (${(mandate.trailing_stop_pct! / lev).toFixed(1)}% price)` : '— off —'} />
                              <SettingRow label="Profit lock" value={trailOn ? `up ${(mandate.trailing_stop_pct! / lev).toFixed(1)}% → stop trails ${((mandate.trailing_stop_pct! / lev) * LOCK_RATIO).toFixed(1)}% behind the best price` : '—'} />
                              <SettingRow label="After trader exits" value={trailOn ? 'no change' : '—'} />
                            </>
                          ) : (
                            <>
                              {num('Stop, % of margin (blank = off)', 'trailing_stop_pct', 'e.g. 50', { min: 1, max: 95 })}
                              {num('Legacy trail after trader exits (not used with profit lock)', 'trailing_stop_exit_pct', 'e.g. 10', { min: 1, max: 95 })}
                            </>
                          )}
                        </SettingGroup>
                      )}

                      <SettingGroup title="Execution & connection">
                        {!editingSettings ? (
                          isHl ? (
                            <>
                              <SettingRow label="Execution" value={modeLabel} wide />
                              <SettingRow label="HL wallet" value={mandate.hl_wallet_address || '— none —'} wide />
                              <SettingRow label="Agent key" value={agentKeyLabel(mandate)} />
                            </>
                          ) : (
                            <>
                              {mandate.mode === 'paper' && <SettingRow label="Execution" value={modeLabel} wide />}
                              <SettingRow label="Account" value={broker?.alpaca_key_id_last4 ? `key …${broker.alpaca_key_id_last4}` : '—'} />
                            </>
                          )
                        ) : isHl ? (
                          <>
                            <SettingField label="Execution mode">
                              <select value={d.execution_mode} onChange={e => set('execution_mode', e.target.value)} className={settingInputCls}>
                                <option value="approval">Approval — tap to enter &amp; exit</option>
                                <option value="auto_exit">Auto-exit — closes automatic, entries need approval</option>
                                <option value="full_auto">Full auto — entries &amp; exits automatic</option>
                              </select>
                            </SettingField>
                            {txt('HL wallet address', 'hl_wallet_address', '0x…40 hex')}
                            <SettingField label={mandate.hl_has_agent_key ? 'Replace agent key (blank = keep current)' : 'Agent key (blank = suggestion-only)'}>
                              <input type="password" value={d.hl_agent_secret} onChange={e => set('hl_agent_secret', e.target.value)} placeholder={mandate.hl_has_agent_key ? '•••••• stored' : '0x… private key'} className={settingInputCls} />
                            </SettingField>
                          </>
                        ) : broker?.account_kind === 'byo_keys' ? (
                          <>
                            {mandate.mode === 'paper' && (
                              <SettingField label="Execution mode (paper only)">
                                <select value={d.execution_mode} onChange={e => set('execution_mode', e.target.value)} className={settingInputCls}>
                                  <option value="approval">Approval — tap to enter &amp; exit</option>
                                  <option value="auto_exit">Auto-exit — closes automatic, entries need approval</option>
                                  <option value="full_auto">Full auto — entries &amp; exits automatic (max {mandate.max_new_positions_per_day || 3} new/day)</option>
                                </select>
                              </SettingField>
                            )}
                            {txt(`Alpaca key ID${broker?.alpaca_key_id_last4 ? ` (current …${broker.alpaca_key_id_last4})` : ''}`, 'alpaca_key_id', 'PK… / AK…  (blank = keep)')}
                            <SettingField label="Alpaca secret (blank = keep current)">
                              <input type="password" value={d.alpaca_secret} onChange={e => set('alpaca_secret', e.target.value)} placeholder="•••••• paste to rotate" className={settingInputCls} />
                            </SettingField>
                          </>
                        ) : null}
                      </SettingGroup>

                      <SettingGroup title="Notifications">
                        {!editingSettings
                          ? <SettingRow label="Telegram chat" value={mandate.telegram_chat_id || '— your DM —'} />
                          : txt('Telegram chat ID (blank = your DM)', 'telegram_chat_id', '-100… for a group')}
                      </SettingGroup>
                    </div>
                  );
                })()}
              </div>

              {/* Style */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-xs uppercase tracking-wider text-parchment/60 font-[var(--font-oswald)]">Style</h3>
                  {savingStyle && <span className="text-[10px] text-parchment/45">Saving…</span>}
                </div>
                <select
                  value={mandate.style || ''}
                  onChange={e => changeStyle(e.target.value || null)}
                  className="w-full bg-ink border border-brass/28 rounded px-3 py-2 text-sm text-parchment focus:outline-none focus:border-brass"
                >
                  <option value="">No style — mandate only</option>
                  {STYLE_OPTIONS.map(s => (
                    <option key={s.key} value={s.key}>{s.name} — {s.tagline}</option>
                  ))}
                </select>
                <p className="text-[11px] text-parchment/45 mt-1.5">
                  Layered above the mandate: every proposal is shaped by style → mandate guidelines → learned memory. Hard mandate rules always override the style.
                </p>
              </div>

              {/* Guidelines */}
              <div>
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-xs uppercase tracking-wider text-parchment/60 font-[var(--font-oswald)]">Guidelines</h3>
                  {!editing ? (
                    <button onClick={() => setEditing(true)} className="text-xs text-brass hover:underline">Edit</button>
                  ) : (
                    <div className="flex gap-2">
                      <button onClick={() => { setEditing(false); setDraftGuidelines(mandate.guidelines); }} className="text-xs text-parchment/60">Cancel</button>
                      <button onClick={saveGuidelines} disabled={saving} className="text-xs text-brass">{saving ? 'Saving…' : 'Save'}</button>
                    </div>
                  )}
                </div>
                {editing ? (
                  <textarea
                    value={draftGuidelines}
                    onChange={e => setDraftGuidelines(e.target.value)}
                    rows={8}
                    className="w-full bg-ink border border-brass/28 rounded px-3 py-2 text-sm text-parchment focus:outline-none focus:border-brass"
                  />
                ) : (
                  <p className="text-sm text-parchment/70 whitespace-pre-wrap">{mandate.guidelines || '(none)'}</p>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Trading Thoughts — the engine's self-authored learnings */}
        <div className="bg-surface border border-brass/28 rounded mb-6">
          <div
            role="button"
            tabIndex={0}
            onClick={() => setLearningsOpen(o => !o)}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setLearningsOpen(o => !o); } }}
            className="w-full flex items-center justify-between gap-3 px-5 py-4 text-left cursor-pointer hover:bg-brass/4"
          >
            <div className="flex items-center gap-3 min-w-0 flex-wrap">
              <span className="text-sm uppercase tracking-wider text-parchment/60 font-[var(--font-oswald)]">
                Trading Thoughts
                {mandate.use_learnings && (
                  <span className="ml-2 text-[9px] px-1.5 py-0.5 rounded bg-bull/15 text-bull tracking-wide">REFERENCED</span>
                )}
              </span>
              <span className="text-xs text-parchment/55 font-mono">
                {mandate.learnings_updated_at
                  ? `updated ${new Date(mandate.learnings_updated_at).toLocaleDateString()} ${new Date(mandate.learnings_updated_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                  : 'not generated yet'}
              </span>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <button
                onClick={e => { e.stopPropagation(); regenerateLearnings(); }}
                disabled={regenLearnings || (() => {
                  if (!mandate.learnings_updated_at) return false;
                  return Date.now() - new Date(mandate.learnings_updated_at).getTime() < 24 * 60 * 60 * 1000;
                })()}
                title={(() => {
                  if (!mandate.learnings_updated_at) return 'Generate trading thoughts';
                  const elapsed = Date.now() - new Date(mandate.learnings_updated_at).getTime();
                  if (elapsed < 24 * 60 * 60 * 1000) {
                    const remainingH = Math.ceil((24 * 60 * 60 * 1000 - elapsed) / (60 * 60 * 1000));
                    return `Available in ~${remainingH}h (once daily)`;
                  }
                  return 'Regenerate trading thoughts';
                })()}
                className="text-xs px-3 py-1.5 rounded font-[var(--font-oswald)] uppercase tracking-wide bg-surface border border-brass/40 text-brass hover:bg-brass/10 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {regenLearnings ? 'Synthesizing…' : 'Regenerate'}
              </button>
              <span className="text-parchment/60 text-xs">{learningsOpen ? '▾' : '▸'}</span>
            </div>
          </div>

          {learningsOpen && (
            <div className="px-5 pb-5 border-t border-brass/18 pt-5 space-y-4">
              <p className="text-[11px] text-parchment/45">
                What the engine has learned from its own closed trades, post-mortems and your notes.
              </p>
              <label className="flex items-start gap-2.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={mandate.use_learnings}
                  disabled={togglingLearnings}
                  onChange={e => toggleUseLearnings(e.target.checked)}
                  className="mt-0.5 accent-brass w-4 h-4"
                />
                <span className="text-xs text-parchment/70 leading-snug">
                  Reference these thoughts when proposing trades.
                  <span className="text-parchment/55"> {mandate.use_learnings ? 'On — proposals use the mandate + these learnings.' : 'Off — proposals use the mandate only.'}</span>
                </span>
              </label>

              {mandate.learnings?.trim() ? (
                <div className="text-sm text-parchment/80">
                  <ReactMarkdown>{mandate.learnings}</ReactMarkdown>
                </div>
              ) : (
                <p className="text-sm text-parchment/45">No trading thoughts yet — they build up as trades close. Hit Regenerate to synthesize from history so far.</p>
              )}
            </div>
          )}
        </div>

        {/* Trades — perps mandates show open positions in the perps panel above */}
        {!isPerps && <div className="bg-surface border border-brass/28 rounded p-5 mb-6">
          <h2 className="text-sm uppercase tracking-wider text-parchment/60 font-[var(--font-oswald)] mb-3">
            Open · {openRows.length}
          </h2>
          {openRows.length === 0 ? (
            <p className="text-sm text-parchment/45">No open positions.</p>
          ) : (
            <div className="overflow-x-auto -mx-5 px-5">
              <OpenPositionsTable rows={openRows} agreement={agreement} perfRefs={perfRefs} />
            </div>
          )}
        </div>}

        <div className="bg-surface border border-brass/28 rounded p-5 mb-6">
          <h2 className="text-sm uppercase tracking-wider text-parchment/60 font-[var(--font-oswald)] mb-3">
            Closed · {closedTrades.length}
          </h2>
          {closedTrades.length === 0 ? (
            <p className="text-sm text-parchment/45">No closed trades.</p>
          ) : (
            <div className="overflow-x-auto -mx-5 px-5">
              {isPerps
                ? <PerpsClosedTable trades={closedTrades} mandate={mandate} />
                : <TradeTable trades={closedTrades} positions={positions} />}
            </div>
          )}
        </div>

        {/* Tick runs */}
        <div className="bg-surface border border-brass/28 rounded p-5 mb-6">
          <h2 className="text-sm uppercase tracking-wider text-parchment/60 font-[var(--font-oswald)] mb-3">Recent ticks</h2>
          {ticks.length === 0 ? (
            <p className="text-sm text-parchment/45">No ticks yet.</p>
          ) : (
            <div className="overflow-x-auto -mx-5 px-5">
            <table className="w-full text-sm min-w-[640px]">
              <thead className="text-left text-xs uppercase text-parchment/45 border-b border-brass/28 font-[var(--font-oswald)]">
                <tr>
                  <th className="py-2 pr-4">When</th>
                  <th className="py-2 pr-4">Window</th>
                  <th className="py-2 pr-4 text-right">Tweets</th>
                  <th className="py-2 pr-4 text-right">Signals</th>
                  <th className="py-2 pr-4 text-right">Decisions</th>
                  <th className="py-2 pr-4 text-right">Proposed</th>
                  <th className="py-2 pr-4 text-right">Mon (o/c/j)</th>
                  <th className="py-2">Note / errors</th>
                </tr>
              </thead>
              <tbody>
                {ticks.map(t => {
                  const errs = t.errors && t.errors.length ? t.errors.join('; ') : '';
                  const noteOrErr = errs || t.note || '';
                  return (
                    <tr key={t.id} className="border-b border-brass/18 last:border-0">
                      <td className="py-2 pr-4 text-xs text-parchment/60 whitespace-nowrap">{new Date(t.created_at).toLocaleString()}</td>
                      <td className="py-2 pr-4 text-xs text-parchment/70">{t.window}</td>
                      <td className="py-2 pr-4 text-right font-mono text-parchment/70">{t.tweets_reviewed}</td>
                      <td className="py-2 pr-4 text-right font-mono text-parchment/70">{t.signals_extracted}</td>
                      <td className="py-2 pr-4 text-right font-mono text-parchment/70">{t.decisions_made}</td>
                      <td className="py-2 pr-4 text-right font-mono text-parchment/70">{t.trades_proposed}</td>
                      <td className="py-2 pr-4 text-right font-mono text-parchment/60 text-xs">{t.monitored_opened}/{t.monitored_closed}/{t.monitored_journaled}</td>
                      <td className="py-2 text-xs" style={{ color: errs ? 'rgb(var(--t-bear))' : 'rgb(var(--t-parchment))' }}>{noteOrErr}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            </div>
          )}
        </div>

        {/* Signals */}
        <div className="bg-surface border border-brass/28 rounded p-5">
          <h2 className="text-sm uppercase tracking-wider text-parchment/60 font-[var(--font-oswald)] mb-3">Recent signals</h2>
          {signals.length === 0 ? (
            <p className="text-sm text-parchment/45">No signals yet.</p>
          ) : (
            <>
            {/* Phones: card stack — the 6-col table squeezed Reason into a ~40px column (≈200px-tall rows, Decision clipped) */}
            <ul className="sm:hidden divide-y divide-brass/18">
              {(showAllSignals ? signalRows : signalRows.slice(0, 15)).map(s => (
                <li key={s.id} className="py-3">
                  <div className="flex items-baseline gap-2 text-sm">
                    <span className="font-mono text-parchment">{s.ticker}</span>
                    {s.direction && (
                      <span className="text-xs" style={{ color: s.direction === 'short' ? 'rgb(var(--t-bear))' : s.direction === 'long' ? 'rgb(var(--t-bull))' : undefined }}>{s.direction}</span>
                    )}
                    {s.conviction != null && <span className="text-xs text-parchment/45">conv {s.conviction}</span>}
                    <span className="ml-auto text-[11px] text-parchment/45 whitespace-nowrap">{new Date(s.tick_at).toLocaleString([], { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>
                  </div>
                  <div className="mt-1 text-xs text-parchment/70 [overflow-wrap:anywhere]">
                    <span className="uppercase tracking-wider text-[10px] text-brass/80 mr-1.5">{signalDecisionLabel(s)}</span>
                    {s.count > 1 && <span className="font-mono text-[10px] text-parchment/45 mr-1.5">×{s.count}</span>}
                    {s.viaCatchUp && <span className="text-[10px] text-parchment/45 mr-1.5">via catch-up</span>}
                    {s.decision_reason && <span className="text-parchment/60">{s.decision_reason}</span>}
                  </div>
                </li>
              ))}
            </ul>
            {signalRows.length > 15 && (
              <button type="button" onClick={() => setShowAllSignals(v => !v)}
                className="sm:hidden mt-3 text-[11px] font-mono text-brass hover:underline">
                {showAllSignals ? 'Show fewer' : `Show all ${signalRows.length}`}
              </button>
            )}
            <div className="hidden sm:block overflow-x-auto -mx-5 px-5">
            <table className="w-full text-sm min-w-[560px]">
              <thead className="text-left text-xs uppercase text-parchment/45 border-b border-brass/28 font-[var(--font-oswald)]">
                <tr>
                  <th className="py-2 pr-4">When</th>
                  <th className="py-2 pr-4">Ticker</th>
                  <th className="py-2 pr-4">Dir</th>
                  <th className="py-2 pr-4">Conv</th>
                  <th className="py-2 pr-4">Decision</th>
                  <th className="py-2">Reason</th>
                </tr>
              </thead>
              <tbody>
                {signalRows.map(s => (
                  <tr key={s.id} className="border-b border-brass/18 last:border-0">
                    <td className="py-2 pr-4 text-xs text-parchment/60 whitespace-nowrap">{new Date(s.tick_at).toLocaleString()}</td>
                    <td className="py-2 pr-4 font-mono text-parchment">{s.ticker}</td>
                    <td className="py-2 pr-4 text-parchment/60">{s.direction || '—'}</td>
                    <td className="py-2 pr-4 text-parchment/60">{s.conviction ?? '—'}</td>
                    <td className="py-2 pr-4 text-xs text-parchment/70">
                      {signalDecisionLabel(s)}
                      {s.count > 1 && <span className="ml-1.5 font-mono text-parchment/45">×{s.count}</span>}
                      {s.viaCatchUp && <span className="block text-[10px] text-parchment/45">via catch-up</span>}
                    </td>
                    <td className="py-2 text-xs text-parchment/60">{s.decision_reason || ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
            </>
          )}
        </div>
      </div>
    </main>
  );
}

const settingInputCls = 'w-full bg-ink border border-brass/28 rounded px-3 py-2 text-sm text-parchment focus:outline-none focus:border-brass';

function SettingField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="text-[10px] uppercase tracking-wider text-parchment/60 font-[var(--font-oswald)] block mb-1">{label}</span>
      {children}
    </label>
  );
}

function SettingGroup({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="rounded border border-brass/18 bg-ink/40 p-3">
      <h4 className="text-[11px] uppercase tracking-wider text-brass/80 font-[var(--font-oswald)] mb-2">{title}</h4>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-3 text-sm">{children}</div>
      {hint && <p className="text-[11px] text-parchment/45 mt-2">{hint}</p>}
    </section>
  );
}

function SettingRow({ label, value, wide }: { label: string; value: string; wide?: boolean }) {
  return (
    <div className={wide ? 'sm:col-span-2' : ''}>
      <dt className="text-[10px] uppercase tracking-wider text-parchment/60 font-[var(--font-oswald)] mb-0.5">{label}</dt>
      <dd className="font-mono text-sm text-parchment break-all">{value}</dd>
    </div>
  );
}

interface PerpsPosition {
  coin: string; side: 'long' | 'short'; size: number; value: number; entry: number | null; mark: number;
  leverage: number; leverage_type: string; margin_used: number; unrealized_pnl: number; roe_pct: number;
  funding_since_open: number; liq_px: number | null; liq_away_pct: number | null;
  stop_px: number | null; stop_away_pct: number | null; stop_trailing: boolean; stop_detail: string | null;
}
interface PerpsSnapshot {
  collateral: number; notional: number; margin_used: number; free_collateral: number;
  effective_leverage: number; maintenance_margin: number; positions: PerpsPosition[];
}

const px = (n: number | null) => (n == null ? '—' : n >= 1000 ? n.toLocaleString(undefined, { maximumFractionDigits: 1 }) : n >= 1 ? n.toFixed(2) : n.toPrecision(4));

// Perps-only view (Hyperliquid): collateral, margin, leverage, liquidation and
// the live (trailing) stop per position. Spot/equity mandates don't render it.
function PerpsPanel({ perps, mandate, tradeIdByCoin }: { perps: PerpsSnapshot | null; mandate: any; tradeIdByCoin: Record<string, string> }) {
  const cap = Number(mandate.hl_max_leverage) || 1;
  const trail = Number(mandate.trailing_stop_pct) || 0;
  const marginPct = perps && perps.collateral > 0 ? (perps.margin_used / perps.collateral) * 100 : null;
  return (
    <div className="bg-surface border border-brass/28 rounded p-4 sm:p-5 mb-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
        <div className="text-[10px] uppercase tracking-wider text-parchment/60 font-[var(--font-oswald)]">Perps · Hyperliquid</div>
        <div className="text-[10px] text-parchment/55 font-mono">
          {cap}x cap · {trail ? `stop ${(trail / cap).toFixed(1)}% px · up ${(trail / cap).toFixed(1)}% → trails ${((trail / cap) * LOCK_RATIO).toFixed(1)}% · no TP` : 'fixed stop + target'}
        </div>
      </div>
      {!perps ? (
        <p className="text-xs text-parchment/50">Loading on-chain account…</p>
      ) : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-4">
            <SnapStat label="Collateral" value={fmtUsd(perps.collateral)} sub="USDC (unified)" />
            <SnapStat label="Margin used" value={fmtUsd(perps.margin_used)} sub={marginPct == null ? undefined : `${marginPct.toFixed(0)}% of collateral`} />
            <SnapStat label="Free collateral" value={fmtUsd(perps.free_collateral)} />
            <SnapStat label="Open notional" value={fmtUsd(perps.notional)} sub={`${perps.positions.length} position${perps.positions.length === 1 ? '' : 's'}`} />
            <SnapStat label="Eff. leverage" value={`${perps.effective_leverage.toFixed(2)}x`} sub="notional ÷ collateral"
              accent={perps.effective_leverage > cap ? 'rgb(var(--t-bear))' : undefined} />
          </div>
          {perps.positions.length > 0 && (
            <div className="overflow-x-auto mt-5 -mx-1">
              <table className="w-full text-xs font-mono min-w-0 sm:min-w-[720px]">
                <thead>
                  <tr className="text-[10px] uppercase tracking-wider text-parchment/50 text-left">
                    <th className="px-1 py-1.5 font-normal">Coin</th>
                    <th className="px-1 py-1.5 font-normal text-right hidden sm:table-cell">Size</th>
                    <th className="px-1 py-1.5 font-normal text-right hidden sm:table-cell">Entry → Mark</th>
                    <th className="px-1 py-1.5 font-normal text-right hidden sm:table-cell">Lev · Margin</th>
                    <th className="px-1 py-1.5 font-normal text-right">uPnL · ROE</th>
                    <th className="px-1 py-1.5 font-normal text-right hidden sm:table-cell">Funding</th>
                    <th className="px-1 py-1.5 font-normal text-right">Stop</th>
                    <th className="px-1 py-1.5 font-normal text-right hidden sm:table-cell">Liq</th>
                  </tr>
                </thead>
                <tbody>
                  {perps.positions.map((p) => (
                    <tr key={p.coin} className="border-t border-brass/14">
                      <td className="px-1 py-2">
                        {tradeIdByCoin[p.coin.toUpperCase()]
                          ? <Link href={`/trading/trades/${tradeIdByCoin[p.coin.toUpperCase()]}`} className="text-brass hover:underline">{p.coin}</Link>
                          : <span className="text-parchment">{p.coin}</span>}{' '}
                        <span className={p.side === 'long' ? 'text-bull' : 'text-bear'}>{p.side === 'long' ? 'LONG' : 'SHORT'}</span>
                        <div className="sm:hidden text-[10px] text-parchment/45">{fmtUsd(p.value)} · {p.leverage}x · {px(p.entry)} → {px(p.mark)}</div>
                      </td>
                      <td className="px-1 py-2 text-right hidden sm:table-cell text-parchment/80">{fmtUsd(p.value)}<div className="text-[10px] text-parchment/45">{p.size} {p.coin}</div></td>
                      <td className="px-1 py-2 text-right hidden sm:table-cell text-parchment/80">{px(p.entry)} → {px(p.mark)}</td>
                      <td className="px-1 py-2 text-right hidden sm:table-cell text-parchment/80">{p.leverage}x {p.leverage_type}<div className="text-[10px] text-parchment/45">{fmtUsd(p.margin_used)}</div></td>
                      <td className="px-1 py-2 text-right" style={{ color: plColor(p.unrealized_pnl) }}>
                        {fmtUsd(p.unrealized_pnl)}<div className="text-[10px]">{p.roe_pct >= 0 ? '+' : ''}{p.roe_pct.toFixed(1)}%</div>
                      </td>
                      <td className="px-1 py-2 text-right hidden sm:table-cell text-parchment/70">{p.funding_since_open >= 0 ? '+' : ''}{p.funding_since_open.toFixed(3)}</td>
                      <td className="px-1 py-2 text-right">
                        {p.stop_px == null ? <span className="text-bear">none</span> : (
                          <span className="text-parchment/80" title={p.stop_detail || undefined}>
                            {px(p.stop_px)}{p.stop_trailing && <span className="ml-1 text-[9px] uppercase text-brass border border-brass/40 rounded px-1">trail</span>}
                            <div className="text-[10px] text-parchment/45">{p.stop_away_pct?.toFixed(1)}% away</div>
                          </span>
                        )}
                      </td>
                      <td className="px-1 py-2 text-right hidden sm:table-cell text-parchment/70">{px(p.liq_px)}<div className="text-[10px] text-parchment/45">{p.liq_away_pct == null ? '' : `${p.liq_away_pct.toFixed(0)}% away`}</div></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// Leverage a perps trade opened at. Trades from before we recorded it fall
// back to the mandate's current cap (shown with a ~ in the table).
function tradeLeverage(t: Trade, mandate: any): number {
  return Number(t.leverage) || Number(mandate?.hl_max_leverage) || 1;
}

function fmtHeld(from: string | null, to: string | null): string {
  if (!from || !to) return '—';
  const h = (new Date(to).getTime() - new Date(from).getTime()) / 3.6e6;
  if (h < 1) return `${Math.max(1, Math.round(h * 60))}m`;
  if (h < 48) return `${h.toFixed(h < 10 ? 1 : 0)}h`;
  return `${(h / 24).toFixed(1)}d`;
}

// Closed perps trades: collateral committed (notional ÷ leverage) and PnL as a
// return on that collateral, which is what the trade actually risked.
function PerpsClosedTable({ trades, mandate }: { trades: Trade[]; mandate: any }) {
  const [showAll, setShowAll] = useState(false);
  let totCollateral = 0;
  let totPnl = 0;
  const rows = trades.map(t => {
    const notional = t.entry_price != null ? Math.abs(Number(t.qty) * t.entry_price) : null;
    const lev = tradeLeverage(t, mandate);
    const collateral = notional != null ? notional / lev : null;
    const pnl = t.realized_pnl_usd != null ? Number(t.realized_pnl_usd) : null;
    const roe = pnl != null && collateral ? (pnl / collateral) * 100 : null;
    if (collateral != null && pnl != null) { totCollateral += collateral; totPnl += pnl; }
    return { t, notional, lev, levKnown: Number(t.leverage) > 0, collateral, pnl, roe };
  });
  const totRoe = totCollateral ? (totPnl / totCollateral) * 100 : null;
  const pctStr = (n: number | null) => (n == null ? '—' : `${n >= 0 ? '+' : ''}${n.toFixed(1)}%`);
  return (
    <>
    <table className="w-full text-xs font-mono sm:min-w-[760px]">
      <thead>
        <tr className="text-[10px] uppercase tracking-wider text-parchment/50 text-left border-b border-brass/28">
          <th className="px-1 py-1.5 font-normal">Coin</th>
          <th className="px-1 py-1.5 font-normal text-right hidden sm:table-cell">Notional</th>
          <th className="px-1 py-1.5 font-normal text-right hidden sm:table-cell">Lev</th>
          <th className="px-1 py-1.5 font-normal text-right hidden sm:table-cell" title="Margin committed: notional ÷ leverage">Collateral</th>
          <th className="px-1 py-1.5 font-normal text-right hidden sm:table-cell">Entry → Exit</th>
          <th className="px-1 py-1.5 font-normal text-right hidden sm:table-cell">Held</th>
          <th className="px-1 py-1.5 font-normal text-right">PnL</th>
          <th className="px-1 py-1.5 font-normal text-right" title="PnL ÷ collateral">ROE</th>
          <th className="px-1 py-1.5 font-normal text-right">Closed</th>
        </tr>
      </thead>
      <tbody>
        {(showAll ? rows : rows.slice(0, 15)).map(({ t, notional, lev, levKnown, collateral, pnl, roe }) => (
          <tr key={t.id} className="border-t border-brass/14">
            <td className="px-1 py-2">
              <Link href={`/trading/trades/${t.id}`} className="text-brass hover:underline">{t.ticker}</Link>{' '}
              <span className={t.side === 'long' ? 'text-bull' : 'text-bear'}>{t.side === 'long' ? 'LONG' : 'SHORT'}</span>
            </td>
            <td className="px-1 py-2 text-right hidden sm:table-cell text-parchment/70">{notional != null ? fmtUsd(notional) : '—'}<div className="text-[10px] text-parchment/45">{t.qty} {t.ticker}</div></td>
            <td className="px-1 py-2 text-right hidden sm:table-cell text-parchment/70" title={levKnown ? undefined : 'Not recorded at entry; assumed mandate cap'}>{levKnown ? '' : '~'}{lev}x</td>
            <td className="px-1 py-2 text-right hidden sm:table-cell text-parchment">{collateral != null ? fmtUsd(collateral) : '—'}</td>
            <td className="px-1 py-2 text-right hidden sm:table-cell text-parchment/70">{px(t.entry_price)} → {px(t.exit_price)}</td>
            <td className="px-1 py-2 text-right hidden sm:table-cell text-parchment/60">{fmtHeld(t.entry_at, t.exit_at)}</td>
            <td className="px-1 py-2 text-right" style={{ color: plColor(pnl) }}>{pnl != null ? fmtUsd(pnl) : '—'}</td>
            <td className="px-1 py-2 text-right" style={{ color: plColor(roe) }}>{pctStr(roe)}</td>
            <td className="px-1 py-2 text-right text-parchment/50 whitespace-nowrap">{t.exit_at ? new Date(t.exit_at).toLocaleDateString([], { month: 'short', day: 'numeric' }) : '—'}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr className="border-t border-brass/28 text-parchment/70">
          <td className="px-1 py-2 uppercase text-[10px] tracking-wider">Total</td>
          <td className="hidden sm:table-cell" />
          <td className="hidden sm:table-cell" />
          <td className="px-1 py-2 text-right hidden sm:table-cell">{fmtUsd(totCollateral)}</td>
          <td className="hidden sm:table-cell" />
          <td className="hidden sm:table-cell" />
          <td className="px-1 py-2 text-right" style={{ color: plColor(totPnl) }}>{fmtUsd(totPnl)}</td>
          <td className="px-1 py-2 text-right" style={{ color: plColor(totRoe) }}>{pctStr(totRoe)}</td>
          <td />
        </tr>
      </tfoot>
    </table>
    {rows.length > 15 && (
      <button type="button" onClick={() => setShowAll(v => !v)}
        className="mt-3 text-[11px] font-mono text-brass hover:underline">
        {showAll ? 'Show fewer' : `Show all ${rows.length}`}
      </button>
    )}
    <p className="sm:hidden mt-2 text-[10px] text-parchment/45 font-mono">Tap a coin for entry, exit, size and leverage.</p>
    </>
  );
}

function SnapStat({
  label,
  value,
  sub,
  accent,
}: {
  label: string;
  value: string;
  sub?: string;
  accent?: string;
}) {
  return (
    <div>
      <div className="text-parchment/60 uppercase tracking-wider text-[10px] font-[var(--font-oswald)] mb-1">
        {label}
      </div>
      <div className="font-mono text-base sm:text-lg leading-tight" style={{ color: accent || 'rgb(var(--t-parchment))' }}>
        {value}
      </div>
      {sub && <div className="text-[10px] text-parchment/55 font-mono mt-0.5">{sub}</div>}
    </div>
  );
}

interface AgreeingSource {
  source_id: string;
  handle_or_url: string;
  display_name: string | null;
  avatar_url: string | null;
  stance: string;
}

// Junto sources whose directional stance matches the position side.
// long → bullish; short → bearish. Neutral/cautious don't count as agreement.
function AgreeingSources({ side, sources }: { side: string; sources: AgreeingSource[] }) {
  const want = side === 'short' || side === 'sell' ? 'bearish' : 'bullish';
  const agree = sources.filter((s) => s.stance === want);
  if (agree.length === 0) return null;
  const shown = agree.slice(0, 4);
  const extra = agree.length - shown.length;
  const tip = `${agree.length} junto source${agree.length === 1 ? '' : 's'} ${want}: ${agree.map((s) => s.display_name || s.handle_or_url).join(', ')}`;
  return (
    <span className="inline-flex items-center -space-x-1.5 align-middle" title={tip}>
      {shown.map((s) =>
        s.avatar_url ? (
          <img
            key={s.source_id}
            src={s.avatar_url}
            alt=""
            className="w-4 h-4 rounded-full object-cover border border-ink bg-raised"
          />
        ) : (
          <span
            key={s.source_id}
            className="w-4 h-4 rounded-full flex items-center justify-center text-[8px] text-brass bg-brass/15 border border-ink"
          >
            {(s.display_name || s.handle_or_url).replace('@', '').slice(0, 1).toUpperCase()}
          </span>
        ),
      )}
      {extra > 0 && <span className="pl-2 text-[10px] text-parchment/55 font-mono">+{extra}</span>}
    </span>
  );
}

interface OpenRow {
  ticker: string;
  pos: {
    qty?: number;
    side?: 'long' | 'short';
    avg_entry_price?: number;
    current_price: number;
    unrealized_pl: number;
    unrealized_intraday_pl?: number;
    prev_day_px?: number | null;
    live_stop?: number | null;
    live_target?: number | null;
    has_stop?: boolean;
    has_target?: boolean;
  };
  trade: Trade | null;
}

type OpenSortKey = 'ticker' | 'side' | 'qty' | 'entry' | 'last' | 'ret' | 'mkt' | 'stop' | 'target' | 'day' | 'unrealized' | 'status';

type PerfTf = '24h' | '1W' | '1Y';
type PerfRefMap = Record<string, { d1: number | null; w1: number | null; y1: number | null }>;

// Asset price performance over the selected window: (live − reference) / reference.
function assetReturnPct(last: number | null | undefined, refs: PerfRefMap[string] | undefined, tf: PerfTf): number | null {
  const ref = !refs ? null : tf === '24h' ? refs.d1 : tf === '1W' ? refs.w1 : refs.y1;
  if (last == null || ref == null || ref <= 0) return null;
  return ((last - ref) / ref) * 100;
}

function openSortVal(row: OpenRow, key: OpenSortKey): number | string | null {
  const { pos, trade, ticker } = row;
  const qty = pos.qty ?? (trade?.qty != null ? Number(trade.qty) : null);
  const last = pos.current_price ?? null;
  switch (key) {
    case 'ticker': return ticker;
    case 'side': return pos.side || trade?.side || '';
    case 'qty': return qty;
    case 'entry': return pos.avg_entry_price ?? trade?.entry_price ?? null;
    case 'last': return last;
    case 'ret': return null; // computed in-component (needs perfRefs + timeframe)
    case 'mkt': return qty != null && last ? qty * last : null;
    case 'stop': return pos.live_stop ?? trade?.stop_price ?? null;
    case 'target': return pos.live_target ?? trade?.target_price ?? null;
    case 'day': return dayPlFor(pos, trade?.entry_at);
    case 'unrealized': return pos.unrealized_pl ?? null;
    case 'status': return trade ? 'open' : 'untracked';
  }
}

function OpenPositionsTable({ rows, agreement, perfRefs }: { rows: OpenRow[]; agreement: Record<string, AgreeingSource[]>; perfRefs: PerfRefMap }) {
  const [sortKey, setSortKey] = useState<OpenSortKey | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [tf, setTf] = useState<PerfTf>('24h');
  const [unrealPct, setUnrealPct] = useState(false); // Unrealized column: false = $, true = % of cost basis

  const clickSort = (k: OpenSortKey) => {
    if (sortKey === k) setSortDir(d => (d === 'asc' ? 'desc' : 'asc'));
    else { setSortKey(k); setSortDir(k === 'ticker' || k === 'side' || k === 'status' ? 'asc' : 'desc'); }
  };

  const valFor = (row: OpenRow, key: OpenSortKey): number | string | null =>
    key === 'ret' ? assetReturnPct(row.pos.current_price, perfRefs[row.ticker], tf) : openSortVal(row, key);

  const sorted = sortKey
    ? [...rows].sort((a, b) => {
        const av = valFor(a, sortKey);
        const bv = valFor(b, sortKey);
        // nulls always sort last, regardless of direction
        if (av == null && bv == null) return 0;
        if (av == null) return 1;
        if (bv == null) return -1;
        let cmp: number;
        if (typeof av === 'number' && typeof bv === 'number') cmp = av - bv;
        else cmp = String(av).localeCompare(String(bv));
        return sortDir === 'asc' ? cmp : -cmp;
      })
    : rows;

  const cols: { key: OpenSortKey; label: string; align?: 'right' }[] = [
    { key: 'ticker', label: 'Ticker' },
    { key: 'side', label: 'Side' },
    { key: 'qty', label: 'Qty', align: 'right' },
    { key: 'entry', label: 'Entry', align: 'right' },
    { key: 'last', label: 'Last', align: 'right' },
    { key: 'ret', label: `Return (${tf})`, align: 'right' },
    { key: 'mkt', label: 'Mkt Value', align: 'right' },
    { key: 'stop', label: 'Stop', align: 'right' },
    { key: 'target', label: 'Target', align: 'right' },
    { key: 'day', label: 'Day P&L', align: 'right' },
    { key: 'unrealized', label: 'Unrealized', align: 'right' },
    { key: 'status', label: 'Status' },
  ];

  return (
    <>
    <div className="flex items-center justify-end gap-1 mb-2">
      <span className="text-[10px] uppercase tracking-wider text-parchment/45 mr-1">Unreal</span>
      {(['$', '%'] as const).map(m => (
        <button
          key={m}
          type="button"
          onClick={() => setUnrealPct(m === '%')}
          className={`text-[11px] px-2 py-0.5 rounded border transition ${(unrealPct ? '%' : '$') === m ? 'border-brass text-brass bg-brass/10' : 'border-brass/20 text-parchment/60 hover:text-parchment/70'}`}
        >
          {m}
        </button>
      ))}
      <span className="text-[10px] uppercase tracking-wider text-parchment/45 mr-1 ml-3">Return</span>
      {(['24h', '1W', '1Y'] as PerfTf[]).map(t => (
        <button
          key={t}
          type="button"
          onClick={() => setTf(t)}
          className={`text-[11px] px-2 py-0.5 rounded border transition ${tf === t ? 'border-brass text-brass bg-brass/10' : 'border-brass/20 text-parchment/60 hover:text-parchment/70'}`}
        >
          {t}
        </button>
      ))}
    </div>
    <table className="w-full text-sm min-w-[960px]">
      <thead className="text-left text-xs uppercase text-parchment/45 border-b border-brass/28 font-[var(--font-oswald)]">
        <tr>
          {cols.map(c => (
            <th key={c.key} className={`py-2 pr-4 ${c.align === 'right' ? 'text-right' : ''}`}>
              <button
                type="button"
                onClick={() => clickSort(c.key)}
                className={`uppercase tracking-wider hover:text-parchment transition ${sortKey === c.key ? 'text-brass' : ''} ${c.align === 'right' ? 'flex-row-reverse' : ''} inline-flex items-center gap-1`}
              >
                {c.label}
                <span className="text-[9px]">{sortKey === c.key ? (sortDir === 'asc' ? '▲' : '▼') : '↕'}</span>
              </button>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {sorted.map(({ ticker, pos, trade }) => {
          const side = pos.side || trade?.side || '—';
          const qty = pos.qty ?? (trade?.qty != null ? Number(trade.qty) : null);
          const entry = pos.avg_entry_price ?? trade?.entry_price ?? null;
          const last = pos.current_price;
          const ret = assetReturnPct(last, perfRefs[ticker], tf);
          const marketValue = qty != null && last ? qty * last : null;
          const stop = pos.live_stop ?? trade?.stop_price ?? null;
          const target = pos.live_target ?? trade?.target_price ?? null;
          const unrealized = pos.unrealized_pl;
          const dayPl = dayPlFor(pos, trade?.entry_at);
          const statusBadge = !trade
            ? { label: 'untracked', color: 'rgb(var(--t-brass))' }
            : { label: 'open', color: 'rgb(var(--t-parchment))' };
          const stopWarn = !!pos.qty && !pos.has_stop;
          const targetWarn = !!pos.qty && !pos.has_target;
          return (
            <tr key={ticker} className="border-b border-brass/18 last:border-0">
              <td className="py-2 pr-4">
                <span className="inline-flex items-center gap-2">
                  {trade ? (
                    <Link href={`/trading/trades/${trade.id}`} className="font-mono text-brass hover:underline">{ticker}</Link>
                  ) : (
                    <span className="font-mono text-brass">{ticker}</span>
                  )}
                  <AgreeingSources side={String(side)} sources={agreement[ticker] || []} />
                </span>
              </td>
              <td className="py-2 pr-4 text-parchment/60">{side}</td>
              <td className="py-2 pr-4 text-right font-mono text-parchment/70">{qty ?? '—'}</td>
              <td className="py-2 pr-4 text-right font-mono text-parchment/70">{entry ? `$${Number(entry).toFixed(2)}` : '—'}</td>
              <td className="py-2 pr-4 text-right font-mono text-parchment">{last ? `$${Number(last).toFixed(2)}` : '—'}</td>
              <td className="py-2 pr-4 text-right font-mono" style={{ color: ret == null ? undefined : plColor(ret) }}>
                {ret == null ? <span className="text-parchment/45">—</span> : `${ret >= 0 ? '+' : ''}${ret.toFixed(2)}%`}
              </td>
              <td className="py-2 pr-4 text-right font-mono text-parchment/70">{marketValue != null ? fmtUsd(marketValue) : '—'}</td>
              <td className="py-2 pr-4 text-right font-mono">
                {stopWarn ? (
                  <span className="text-bear" title="No stop order live at broker">⚠ {stop ? `$${Number(stop).toFixed(2)}` : '—'}</span>
                ) : (
                  <span className="text-parchment/60">{stop ? `$${Number(stop).toFixed(2)}` : '—'}</span>
                )}
              </td>
              <td className="py-2 pr-4 text-right font-mono">
                {targetWarn ? (
                  <span className="text-bear" title="No target order live at broker">⚠ {target ? `$${Number(target).toFixed(2)}` : '—'}</span>
                ) : (
                  <span className="text-parchment/60">{target ? `$${Number(target).toFixed(2)}` : '—'}</span>
                )}
              </td>
              <td className="py-2 pr-4 text-right font-mono" style={{ color: plColor(dayPl) }}>
                {fmtUsd(dayPl)}
              </td>
              <td className="py-2 pr-4 text-right font-mono" style={{ color: plColor(unrealized) }}>
                {(() => {
                  if (!unrealPct) return fmtUsd(unrealized);
                  const basis = qty != null && entry ? Math.abs(qty * Number(entry)) : null;
                  if (!basis) return '—';
                  const pct = (unrealized / basis) * 100;
                  return `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`;
                })()}
              </td>
              <td className="py-2 pr-4 text-xs" style={{ color: statusBadge.color }}>{statusBadge.label}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
    </>
  );
}

function TradeTable({
  trades,
  positions,
  showLive,
}: {
  trades: Trade[];
  positions: Record<string, {
    current_price: number;
    unrealized_pl: number;
    unrealized_intraday_pl?: number;
    live_stop?: number | null;
    live_target?: number | null;
    has_stop?: boolean;
    has_target?: boolean;
  }>;
  showLive?: boolean;
}) {
  // PnL column can be shown as absolute USD or as % of cost basis. Click the header to toggle.
  const [pnlMode, setPnlMode] = useState<'usd' | 'pct'>('usd');
  return (
    <table className="w-full text-sm min-w-[720px]">
      <thead className="text-left text-xs uppercase text-parchment/45 border-b border-brass/28 font-[var(--font-oswald)]">
        <tr>
          <th className="py-2 pr-4">Ticker</th>
          <th className="py-2 pr-4">Side</th>
          <th className="py-2 pr-4 text-right">Qty</th>
          <th className="py-2 pr-4 text-right">Entry</th>
          <th className="py-2 pr-4 text-right" title="Cost basis at entry (qty × entry price)">Mkt Value</th>
          {showLive && <th className="py-2 pr-4 text-right">Last</th>}
          <th className="py-2 pr-4 text-right">Stop</th>
          <th className="py-2 pr-4 text-right">Target</th>
          <th className="py-2 pr-4 text-right">Exit</th>
          {showLive && <th className="py-2 pr-4 text-right">Unrealized</th>}
          <th className="py-2 pr-4 text-right">
            <button
              type="button"
              onClick={() => setPnlMode(m => (m === 'usd' ? 'pct' : 'usd'))}
              className="uppercase hover:text-parchment/80 transition cursor-pointer"
              title="Toggle between dollar and percent P/L"
            >
              PnL <span className="text-parchment/35">({pnlMode === 'usd' ? '$' : '%'})</span>
            </button>
          </th>
          <th className="py-2 pr-4">Status</th>
        </tr>
      </thead>
      <tbody>
        {trades.map(t => {
          const pos = positions[t.ticker?.toUpperCase()];
          const costBasis = t.entry_price != null ? Math.abs(t.qty * t.entry_price) : null;
          const pnlPct = t.realized_pnl_usd != null && costBasis ? (t.realized_pnl_usd / costBasis) * 100 : null;
          return (
            <tr key={t.id} className="border-b border-brass/18 last:border-0">
              <td className="py-2 pr-4">
                <Link href={`/trading/trades/${t.id}`} className="font-mono text-brass hover:underline">{t.ticker}</Link>
              </td>
              <td className="py-2 pr-4 text-parchment/60">{t.side}</td>
              <td className="py-2 pr-4 text-right font-mono text-parchment/70">{t.qty}</td>
              <td className="py-2 pr-4 text-right font-mono text-parchment/70">{t.entry_price ? `$${t.entry_price.toFixed(2)}` : '—'}</td>
              <td className="py-2 pr-4 text-right font-mono text-parchment/70">{costBasis != null ? fmtUsd(costBasis) : '—'}</td>
              {showLive && (
                <td className="py-2 pr-4 text-right font-mono text-parchment">
                  {pos ? `$${pos.current_price.toFixed(2)}` : '—'}
                </td>
              )}
              <td className="py-2 pr-4 text-right font-mono">
                {showLive && t.status === 'open' && pos && !pos.has_stop ? (
                  <span className="text-bear" title="No stop order live at broker">⚠ {t.stop_price ? `$${t.stop_price.toFixed(2)}` : '—'}</span>
                ) : (
                  <span className="text-parchment/60">
                    {(pos?.live_stop ?? t.stop_price) ? `$${(pos?.live_stop ?? t.stop_price)!.toFixed(2)}` : '—'}
                  </span>
                )}
              </td>
              <td className="py-2 pr-4 text-right font-mono">
                {showLive && t.status === 'open' && pos && !pos.has_target ? (
                  <span className="text-bear" title="No target order live at broker">⚠ {t.target_price ? `$${t.target_price.toFixed(2)}` : '—'}</span>
                ) : (
                  <span className="text-parchment/60">
                    {(pos?.live_target ?? t.target_price) ? `$${(pos?.live_target ?? t.target_price)!.toFixed(2)}` : '—'}
                  </span>
                )}
              </td>
              <td className="py-2 pr-4 text-right font-mono text-parchment/70">{t.exit_price ? `$${t.exit_price.toFixed(2)}` : '—'}</td>
              {showLive && (
                <td
                  className="py-2 pr-4 text-right font-mono"
                  style={{ color: plColor(pos ? pos.unrealized_pl : null) }}
                >
                  {pos ? fmtUsd(pos.unrealized_pl) : '—'}
                </td>
              )}
              <td className="py-2 pr-4 text-right font-mono" style={{ color: plColor(t.realized_pnl_usd) }}>
                {pnlMode === 'pct'
                  ? (pnlPct != null ? `${pnlPct >= 0 ? '+' : ''}${pnlPct.toFixed(2)}%` : '—')
                  : fmtUsd(t.realized_pnl_usd)}
              </td>
              <td className="py-2 pr-4 text-xs text-parchment/60">{t.status}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function agentKeyLabel(m: { hl_has_agent_key: boolean; hl_agent_status?: { agent: string | null; approved: boolean; validUntil: number | null; error?: string } | null }): string {
  if (!m.hl_has_agent_key) return '— not set (suggestion-only) —';
  const st = m.hl_agent_status;
  if (!st || st.error) return '✓ set (suggestion + execute)';
  const short = st.agent ? `${st.agent.slice(0, 6)}…${st.agent.slice(-4)}` : '';
  if (!st.approved) return `⚠️ ${short} not approved on Hyperliquid (expired/replaced) — replace the key`;
  if (st.validUntil == null) return `✓ ${short} approved`;
  const days = Math.floor((st.validUntil - Date.now()) / 86_400_000);
  const date = new Date(st.validUntil).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  return `${days <= 14 ? '⚠️' : '✓'} ${short} approved · expires ${date} (${days}d)`;
}
