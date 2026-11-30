# StayDirect — AI Connector for Vacation Rentals (Spec)

_As of 2026-11-30. Working name; placeholder domain `staydirect.ai`._
Living version (with diagrams): https://claude.ai/artifact/6B7mxzzgBNUk4Yhbtsexkk

Companion files: [`schema.sql`](./schema.sql) (starter Postgres schema), [`mcp-tools.json`](./mcp-tools.json) (connector tool definitions).

## Summary

StayDirect lets vacation-rental owners list a property once, cheaply, and have it found and booked by guests' AI assistants (Claude, ChatGPT and other MCP clients) without paying OTA fees of roughly 14–17% of booking value.

- **Problem:** Airbnb and Vrbo own discovery, so owners pay high fees and can't build direct relationships with guests. Direct-booking websites cost money to build and still don't get found.
- **Shift:** Guests increasingly start trip planning in an AI assistant. Assistants can call connectors (MCP servers) for live inventory, availability and quotes.
- **Product:** A multi-tenant MCP connector plus an owner dashboard. Owners enter their listing or sync their calendar; guests' agents search, quote, ask questions and request bookings; owners approve and get paid through Stripe.
- **Positioning:** Free to list, a flat low monthly fee to take direct bookings. Pitch: "keep ~12% more of every booking."

## Discovery model

Guests add one directory connector, and it searches every listing on the platform. Per-property endpoints and listing pages catch guests who arrive by other routes. Guests won't add a connector per rental, so the directory is where discoverability comes from.

```
 Guest's AI assistant (Claude, ChatGPT, any MCP client)      Web agents & search
          |                          |                                |
 Directory connector (/mcp)   Property endpoint (/mcp/p/slug)   Listing page (JSON-LD)
          \__________________________|________________________________/
                                     |
             StayDirect core: search, quotes, holds, bookings, inquiries, verification
                 /                   |                         \
        Owner dashboard         iCal sync               Stripe Connect
     (form, owner connector)  (import / export)   (checkout, deposits, payouts, identity)
```

- **Directory connector (`/mcp`)**. Distribution: the Claude connector directory, the ChatGPT apps directory and the official MCP registry. The listing copy targets trip-planning queries.
- **Property endpoint (`/mcp/p/[slug]`)**. The owner shares it on their own site, in guest emails and on social: "Ask your AI about our place." It also works as a lightweight direct-booking site.
- **Listing page (`/p/[slug]`)**. Server-rendered HTML with schema.org `VacationRental` JSON-LD, Open Graph tags and an `llms.txt` index. Agents that browse the web and search engines can find it without any connector.

## Connector tool surface

| Tool | Tier | What it does |
| --- | --- | --- |
| `search_rentals` | Guest, public | Filter by location or radius, dates, guests, bedrooms, amenities, pets and max price. Returns ranked summaries. |
| `get_listing` | Guest, public | Description, photos, amenities, house rules, permit number, owner verification status. |
| `check_availability` | Guest, public | Whether a date range is open. |
| `find_nearest_open_dates` | Guest, public | Closest open windows of N nights around a requested range. |
| `get_quote` | Guest, public | Itemized total: nightly rate, cleaning fee, taxes, deposit, total. Each quote has an ID and expires after 30 minutes. |
| `get_policies` | Guest, public | Cancellation, check-in and check-out, house rules, deposit terms. |
| `send_inquiry` | Guest, public | Question to the owner (needs a guest email); the reply is relayed by email. |
| `request_booking` | Guest, signed in | Turns a quote into a hold and returns a hosted checkout link. The guest pays there; the agent never handles card data. |
| `get_booking` / `list_my_bookings` | Guest, signed in | Status, check-in details once confirmed. |
| `request_change` / `request_cancellation` | Guest, signed in | Sent to the owner; refunds follow the stated policy. |
| `update_listing` / `set_rates` / `block_dates` | Owner | Manage the listing from the owner's own assistant. |
| `list_inquiries` / `reply_inquiry` / `approve_booking` / `decline_booking` | Owner | Work the inbox and approve bookings. |

Design rules:
- Prices and policies come only from tool results, and every quote states what's included.
- Results return structured JSON plus a short text summary, so weaker agents still present them correctly.
- Every signed-in write needs the guest's explicit approval in the agent.
- Each listing carries a canonical URL, so an agent can hand the guest a link to the listing.

## Owner data ingestion

| Method | Covers | Effort | Phase | Notes |
| --- | --- | --- | --- | --- |
| AI-assisted form | Listing content | Low | 1 | Owner pastes their own description, house rules and amenities. Haiku structures the text into fields, and the owner reviews it. |
| iCal import | Availability | Low | 1 | Owner adds the iCal export URL from each channel (Airbnb, Vrbo, Booking.com). We poll every 15 minutes. |
| iCal export | Blocking dates elsewhere | Low | 2 | One feed URL per property, which the owner adds to each OTA so StayDirect bookings block those calendars. |
| Rate rules | Pricing | Low | 1 | Base nightly rate, weekend rate, seasonal overrides, minimum stay, cleaning fee, extra-guest fee. |
| PMS / channel-manager APIs | Content, rates, availability (two-way) | High | 3 | Candidates: Hostaway, Guesty, Hospitable, OwnerRez, Lodgify. Gives real-time availability, which allows instant book. |

We do **not** scrape Airbnb or Vrbo listing pages. It breaks their terms of service and puts owners' accounts at risk.

## Booking and payments

The owner is the merchant of record through Stripe Connect Express. Bookings are request-to-book by default because iCal sync lags. Instant book is only for owners syncing through a PMS.

1. The agent calls `get_quote`, then `request_booking` after the guest approves. We place a 24-hour hold on the dates and return a hosted checkout link.
2. On the hosted page, the guest signs in by email magic link, e-signs the rental agreement, and authorizes the card for the total. Funds are authorized, not captured.
3. The owner gets the request by SMS, email or Telegram, with Approve and Decline buttons.
4. **Approve:** we capture the payment, block the dates, update the iCal export, and send confirmation plus check-in instructions.
5. **Decline, or no answer within 24 hours:** we release the authorization and the hold, and the guest is told. The agent can call `find_nearest_open_dates` or search again.

- **Double booking.** Airbnb reads external iCal feeds only every few hours. Controls: re-check our imported calendars at request time, the owner confirms before payment is captured, and a stated rebooking or refund guarantee.
- **Security deposit.** A separate card authorization placed 1 day before check-in and released 3 days after check-out unless the owner files a claim.
- **Payouts.** Stripe pays the owner on a schedule the owner picks. Our fee is taken as a Stripe application fee, or billed as a subscription.
- **Refunds.** Each listing picks one of three cancellation policies (flexible, moderate, strict); refunds are computed automatically from the chosen policy.

## Pricing and business model

| Tier | Price | Includes |
| --- | --- | --- |
| Free | $0 | Listing, directory connector, listing page, inquiries relayed to the owner. The owner closes the booking themselves. |
| Direct Book | $19 per property per month, or $190 per year | Booking, payments, rental agreements, deposits, iCal sync both ways, owner connector. |
| Pro (managers, 5+ units) | $12 per property per month | Direct Book plus PMS sync, instant book, team seats, analytics. |

Stripe processing (~2.9% + 30¢) is passed through to the owner on every booking. No guest service fee. Example, a $2,000 stay: an OTA takes roughly $300 (host and guest fees combined); StayDirect costs about $58 in Stripe processing plus the monthly fee. Figures are approximate; confirm current OTA fee structures before using them in marketing. Alternative to test: no monthly fee, 2% per booking.

## Trust, safety, tax and regulation

| Requirement | How we meet it | Phase |
| --- | --- | --- |
| Owner identity | Stripe Identity (ID document + selfie) | 1 |
| Property control | Proof of address, or a link to an existing OTA listing whose name and photos match | 1 |
| STR permit | Permit number field, required in markets that mandate one; shown on the listing | 1 |
| Guest identity | Email + phone at checkout; ID check optional per listing | 2 |
| Payment safety | Card data stays on Stripe-hosted pages; payment is captured only after owner approval | 2 |
| Damage protection | Card-hold deposit; partner with an STR insurance provider (to be chosen) | 2 |
| Disputes and refunds | Published policy; Stripe dispute handling; refund guarantee for owner cancellations | 2 |
| Lodging and occupancy tax | Tax shown on quotes; the owner attests they remit, or we integrate a filing service such as Avalara MyLodgeTax | 2 |
| Reviews | Verified-stay reviews only; owners can link their OTA profiles | 3 |
| Fraud monitoring | Duplicate-photo detection, price-anomaly flags, payments only through the platform | 2 |

Legal review is needed before Phase 2: marketplace facilitator tax rules by state, STR permit rules in the launch markets, and terms of service plus the rental-agreement template.

## Architecture and data model

The stack is the same as myjunto: one Next.js app on Vercel, backed by Supabase Postgres.

- **MCP server:** Streamable HTTP transport, built with `@modelcontextprotocol/sdk`. Three endpoints:
  - `/mcp`: the directory
  - `/mcp/p/[slug]`: a single property
  - `/mcp/owner`: owner tools, behind OAuth
- **Guest auth:** OAuth 2.1 on the MCP server for signed-in tools; email magic link on the hosted checkout.
- **Search:** Postgres with PostGIS for location and radius, plus availability and price filters. Ranking adds pgvector embeddings of listing text.
- **Jobs:** Vercel cron. iCal pull every 15 minutes, hold expiry every 5 minutes, deposit authorizations daily.
- **Owner notifications:** Resend email, Twilio SMS, Telegram (same pattern as myjunto's trade approvals).
- **Payments:** Stripe Connect Express, Checkout, Identity, Billing.
- **AI:** Claude Haiku for structuring listing text and drafting inquiry replies for owners to approve.

See [`schema.sql`](./schema.sql). Availability uses an exclusion constraint (`daterange` + GiST), so two confirmed bookings or holds can never overlap at the database level.

## Phased roadmap

| Phase | When | Scope | Exit gate (proposed targets) |
| --- | --- | --- | --- |
| 1. Discovery MVP | Weeks 1–6 | Owner form and photos, iCal import, rate rules, listing pages + JSON-LD, directory connector, inquiries and owner alerts, owner ID verification | Gate A: 50 verified listings, 30 agent inquiries/month in one market |
| 2. Direct booking | Weeks 7–12 | Stripe Connect payouts, request-to-book and holds, agreements and deposits, iCal export, paid tier, legal and tax review | Gate B: 100 paid properties, under 1% double bookings |
| 3. Scale | Week 13 onward | PMS integrations, instant book, owner connector, verified reviews, manager tier, second market | — |

Metrics from day one:
- Agent tool calls per listing per week
- Inquiries per listing per month
- Inquiry-to-booking conversion
- Time to owner reply
- Double-booking rate
- Owner churn

## Risks and open questions

| Risk | Mitigation |
| --- | --- |
| Cold start (too few listings for search to be useful) | Seed 1–2 dense markets; recruit through local owner groups and property managers; free tier |
| Agents don't call our connector | Directory listings, structured data, per-property share links; track `agent_events` from day one |
| Scams and fake listings damage trust | Mandatory verification before search visibility; payments only through the platform |
| Double bookings from iCal lag | Request-to-book, re-check calendars at request time, rebooking guarantee |
| Airbnb, Vrbo or Google launch their own agent integrations | Compete on owner cost and control, not inventory breadth |
| Tax and permit compliance | Legal review before Phase 2; tax-filing partner |

Open questions:
- [ ] Target segment: owners with 1–2 properties, or small managers with 5–50 units?
- [ ] Launch inquiry-only (Phase 1) publicly, or wait for booking (Phase 2)?
- [ ] Pricing model: $19/month flat, or 2% per booking?
- [ ] Launch markets?
- [ ] Product name and domain.
- [ ] Standalone company and repo, or a vertical inside myjunto?
