# Memetics v0 backtest (Dec 10 2026): valuation premium does NOT predict rollover losers

**Question:** when a sector's 50kfeet/myjunto phase flips to rolling over / dropping, do the names with the biggest valuation premium over peers fall hardest? (Premise of the "rollover short list".)

**Method** (`scripts/memetics/backtest.py`, flips via `scripts/memetics/phases.ts` = production `classifyPhase`):
- Flip = ETF phase enters rolling_over/dropping and doesn't get back to running/breaking_out for 40 sessions. Every flip in the window is scored (no hindsight in choosing the date).
- Point-in-time fundamentals from SEC XBRL companyfacts (facts *filed* before the flip): TTM revenue, yoy growth, gross margin, cash, debt, shares → EV/Sales. Split-aware Yahoo prices.
- Premium = residual of log(EV/S) ~ growth + gross margin across the sector's names. Expansion = 12m Δlog(EV/S) vs sector median. Score = ⅔ z(premium) + ⅓ z(expansion). Attention leg has no pre-myjunto history, so it is not in the backtest.
- Outcome = forward return minus the sector ETF at 63/126/252 sessions. Pooled by within-event percentile rank.
- Episodes: Software 2021 (IGV), EV 2021 (DRIV), Semis 2022 (SMH), Solar 2023 (TAN), Semis 2024–25 (SMH), Crypto miners 2024 (WGMI), Software 2025 (IGV): 43 flips, ~980 name-observations.

**Results** (Spearman ρ of rank vs forward excess return; negative = works)

| subset | score 63d | score 126d | raw EV/S 63d | 12m momentum 126d |
|---|---|---|---|---|
| all 43 flips | +0.06 | +0.08 | −0.01 | +0.15 |
| real rollovers (ETF −10%+ over 6m, 23 flips) | −0.04 | −0.00 | −0.18 | +0.08 |
| false flips (20) | +0.15 | +0.17 | +0.16 | +0.26 |

- Only the textbook case works: Software, Dec 1 2021: ρ −0.34, top quintile −37pp vs bottom over 6m (NET, ZS, BILL, DDOG, MDB).
- In real rollovers the peer-adjusted premium is ~0. *Raw* EV/S is mildly predictive (ρ −0.18 at 3m, top−bottom ≈ −9pp). Regressing on growth removes the signal: in 2022 high growth itself was the crowded factor.
- On false flips (most flips), high-premium / expanding names keep outperforming: the score is a quality/momentum proxy there. Shorting it on every flip loses.

**Verdict:** don't ship valuation-premium memetics as a rollover short list. Effective sample is ~7 sector episodes; survivorship bias (acquired/delisted names missing) flatters the losers' side.

**If revisited:** (1) the attention leg (mention velocity, crowd vs smart money) is the untested part, so log it forward from now and score it live; (2) gate on a stricter flip (e.g. ETF also below 200d and −10% off high) since false flips dominate; (3) try raw EV/S + attention-rolling-over timing rather than the peer-adjusted residual.

Re-run: `python3 scripts/memetics/backtest.py` (cache in `$MEMETICS_CACHE`, default workspace `state/memetics`, ~25MB).
