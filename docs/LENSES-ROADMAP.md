# Lenses: curators → connectors → decisions (roadmap, Dec 7 2026)

Origin: myjunto was built so curators benefit from making useful dispatches. New framing: anything
that *selects signal* is a **lens**, consumed through connectors (MCP), alerts, dispatches, or mandates.

## What a lens is
Inputs: a set of voices (junto) and/or HL wallets, plus optional screen filters (phase, sector phase, crowd).
Output: a stream of signals, e.g. a voice opens a call, a lens name turns phase, a wallet adds.
It has an owner (a curator or "auto") and gets a forward-tested scorecard like a voice.

Existing pieces that are already lenses: juntos (voice sets), sector smart-money juntos (auto-curated),
the HL top-10 wallets, screener filters, and dispatches (a lens rendered as prose). Mandates are the
execution consumer.

## Steps
1. **Lens object + MCP**: list_lenses / get_lens_signals tools; log every MCP call (tool, lens, client) = demand data.
2. **Subscribe anywhere**: per-lens alerts (Discord/Telegram/email/X DM) when the lens fires. Follower counts = popularity.
3. **Scorecards + discovery**: forward outcomes for every lens signal (reuse the shadow ledger). Public board ranks
   lenses and voices by forward record, specialty, earliness (called it before the crowd), and followers.
   Nominate a handle → backfill + score in shadow for 30 days → promote if it clears the bar.
4. **Curator attribution**: usage per lens (MCP calls, subscribers, mandates following) → earned credits bucket.
5. **Follow with money**: a mandate can follow any lens; paper first, then live (HL autopilot = the template).
6. **Token** once 1–4 show real usage: stake for premium lenses, pay curators, DIEM-funded shared AI layer.
