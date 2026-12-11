// Curated metadata for every page route. generated.json (scripts/gen-sitemap.mjs) supplies the
// real link graph; this file supplies group / purpose / access. A test fails if a route exists
// without an entry here, so new pages have to be placed on the map.
export type Access = 'public' | 'login' | 'operator' | 'admin' | 'alias';
export type Group =
  | 'Entry & marketing' | 'Signal: discover' | 'Signal: build & manage' | 'Trade'
  | 'Account' | 'Docs & legal' | 'Admin' | 'Redirect aliases';

export const GROUP_ORDER: Group[] = [
  'Entry & marketing', 'Signal: discover', 'Signal: build & manage', 'Trade', 'Account', 'Docs & legal', 'Admin', 'Redirect aliases',
];

export const GROUP_BLURB: Record<Group, string> = {
  'Entry & marketing': 'What a logged-out visitor lands on, and how they get signed up.',
  'Signal: discover': 'Read-only intelligence: dispatches, sources, tickers, call track records.',
  'Signal: build & manage': 'Creating and managing your own juntos, dispatches, theses and watchlists.',
  'Trade': 'Discover traders, browse positions, run copy-trading mandates (Operator tier).',
  'Account': 'Settings, keys, profile, billing.',
  'Docs & legal': 'Documentation, policies, design reference.',
  'Admin': 'Platform-admin only (ADMIN_EMAILS).',
  'Redirect aliases': 'Old URLs that just redirect. Kept so links do not break.',
};

export interface PageMeta { group: Group; title: string; purpose: string; access: Access }

export const REGISTRY: Record<string, PageMeta> = {
  '/': { group: 'Entry & marketing', title: 'Home', purpose: 'Logged-out home (pulse dashboard) / signed-in landing.', access: 'public' },
  '/about': { group: 'Entry & marketing', title: 'About (old landing)', purpose: 'Original marketing landing page, moved off the home route.', access: 'public' },
  '/pulse': { group: 'Entry & marketing', title: 'Pulse', purpose: 'Market heatmap + sentiment gauge from tracked sources.', access: 'public' },
  '/sectors': { group: 'Signal: discover', title: 'Sectors & trend phases', purpose: 'Daily price-only trend phase for market, sectors, industries and every tracked name.', access: 'public' },
  '/pods': { group: 'Signal: discover', title: 'Pods', purpose: 'Analysts ranked on 1–6 month call outcomes, grouped into pods by who they interact with.', access: 'public' },
  '/sectors/[etf]': { group: 'Signal: discover', title: 'Sector / industry page', purpose: 'One market, sector or industry ETF: its phase, its tracked names by phase, and recent turns (SEO landing).', access: 'public' },
  '/pricing': { group: 'Entry & marketing', title: 'Pricing', purpose: 'Tiers (Free / Pro / Operator) and upgrade.', access: 'public' },
  '/demos': { group: 'Entry & marketing', title: 'Demos', purpose: 'Sample dispatches / product demos.', access: 'public' },
  '/login': { group: 'Entry & marketing', title: 'Log in', purpose: 'Sign in / sign up (Google, X, email link).', access: 'public' },
  '/welcome': { group: 'Entry & marketing', title: 'Welcome', purpose: 'First-run flow incl. free one-time sample dispatch.', access: 'login' },
  '/onboarding': { group: 'Entry & marketing', title: 'Onboarding wizard', purpose: 'Step-by-step setup of a first junto.', access: 'login' },

  '/explore': { group: 'Signal: discover', title: 'Dispatches', purpose: 'Browse public dispatches (newsletters).', access: 'public' },
  '/sources': { group: 'Signal: discover', title: 'Sources', purpose: 'Directory of tracked analysts/accounts.', access: 'public' },
  '/sources/[handle]': { group: 'Signal: discover', title: 'Source profile', purpose: 'One analyst: calls, track record, smart-money status.', access: 'public' },
  '/tickers/[ticker]': { group: 'Signal: discover', title: 'Ticker page', purpose: 'Who is talking about a ticker + their calls (SEO landing).', access: 'public' },
  '/top-calls': { group: 'Signal: discover', title: 'Top calls', purpose: 'Best-performing source calls.', access: 'public' },
  '/leaderboard': { group: 'Signal: discover', title: 'Leaderboard / Discover', purpose: 'Ranked sources and traders.', access: 'public' },
  '/juntos': { group: 'Signal: discover', title: 'Juntos', purpose: 'Public juntos (curated source groups).', access: 'public' },
  '/junto/[id]': { group: 'Signal: discover', title: 'Junto', purpose: 'A junto: its sources, dispatches and (if any) mandate.', access: 'public' },
  '/newsletter/[id]': { group: 'Signal: discover', title: 'Dispatch', purpose: 'A dispatch and its archive of runs.', access: 'public' },
  '/newsletter/[id]/[runId]': { group: 'Signal: discover', title: 'Dispatch run', purpose: 'One issue of a dispatch (also the OG-image / share target).', access: 'public' },

  '/dashboard': { group: 'Signal: build & manage', title: 'Today', purpose: 'Signed-in home: today\'s brief, watchlist, junto and library.', access: 'login' },
  '/create': { group: 'Signal: build & manage', title: 'Create', purpose: 'Entry point to make a dispatch or junto.', access: 'login' },
  '/junto/new': { group: 'Signal: build & manage', title: 'New junto', purpose: 'Create a junto.', access: 'login' },
  '/junto/[id]/edit': { group: 'Signal: build & manage', title: 'Edit junto', purpose: 'Sources, settings, mandate link.', access: 'login' },
  '/newsletter/[id]/edit': { group: 'Signal: build & manage', title: 'Edit dispatch', purpose: 'Prompt, schedule, visibility.', access: 'login' },
  '/list-to-brief': { group: 'Signal: build & manage', title: 'List to brief', purpose: 'Turn a pasted list into a one-off brief.', access: 'login' },
  '/prompt': { group: 'Signal: build & manage', title: 'Prompt', purpose: 'Prompt editor / tester.', access: 'login' },
  '/watchlists': { group: 'Signal: build & manage', title: 'Watchlists', purpose: 'Your watchlists (incl. TradingView sync).', access: 'login' },
  '/watchlists/[id]': { group: 'Signal: build & manage', title: 'Watchlist', purpose: 'One watchlist.', access: 'login' },
  '/theses': { group: 'Signal: build & manage', title: 'Theses', purpose: 'Your investment theses.', access: 'login' },
  '/theses/new': { group: 'Signal: build & manage', title: 'New thesis', purpose: 'Create a thesis.', access: 'login' },
  '/theses/[id]': { group: 'Signal: build & manage', title: 'Thesis', purpose: 'One thesis and its tracking.', access: 'login' },
  '/flows': { group: 'Signal: build & manage', title: 'Flows', purpose: 'Automation flows.', access: 'login' },
  '/history': { group: 'Signal: build & manage', title: 'History', purpose: 'Your past dispatch runs.', access: 'login' },

  '/trade': { group: 'Trade', title: 'Trade hub', purpose: 'Overview of the Trade product.', access: 'public' },
  '/trade/basket': { group: 'Trade', title: 'Baskets (BYOB)', purpose: 'Build weighted Hyperliquid baskets and rebalance at a drift threshold.', access: 'public' },
  '/trade/book': { group: 'Trade', title: 'The Book', purpose: 'Hyperliquid portfolio (long/short/net/gross) with order entry.', access: 'public' },
  '/trade/top-traders': { group: 'Trade', title: 'HL Top 10', purpose: 'Live Hyperliquid roster the mandate copies.', access: 'public' },
  '/trades': { group: 'Trade', title: 'Best trades', purpose: 'Filterable browser of source positions.', access: 'public' },
  '/trades/[sourceId]/[ticker]': { group: 'Trade', title: 'Source trade', purpose: 'One source\'s trade history on a ticker.', access: 'public' },
  '/positions': { group: 'Trade', title: 'Positions', purpose: 'Heatmap of what tracked sources hold.', access: 'public' },
  '/positions/[ticker]': { group: 'Trade', title: 'Position / ticker view', purpose: 'Chart + who is positioned in a ticker.', access: 'public' },
  '/trading': { group: 'Trade', title: 'Mandates', purpose: 'Your trading mandates.', access: 'operator' },
  '/trading/[mandateId]': { group: 'Trade', title: 'Mandate', purpose: 'One mandate: guidelines, learnings, trades.', access: 'operator' },
  '/trading/portfolio': { group: 'Trade', title: 'Portfolio', purpose: 'Aggregate portfolio across mandates.', access: 'operator' },
  '/trading/trades/[tradeId]': { group: 'Trade', title: 'Trade detail', purpose: 'One trade: thesis, journal, post-mortem.', access: 'operator' },
  '/account/open': { group: 'Trade', title: 'Open account', purpose: 'Broker account opening flow.', access: 'login' },

  '/settings': { group: 'Account', title: 'Settings', purpose: 'Profile, notifications, TradingView, billing links.', access: 'login' },
  '/settings/api-keys': { group: 'Account', title: 'API keys', purpose: 'Create / revoke API keys.', access: 'login' },
  '/profile': { group: 'Account', title: 'Profile', purpose: 'Your public profile.', access: 'login' },

  '/docs': { group: 'Docs & legal', title: 'Docs', purpose: 'Documentation index.', access: 'public' },
  '/docs/api': { group: 'Docs & legal', title: 'API docs', purpose: 'Public API reference.', access: 'public' },
  '/docs/flow': { group: 'Docs & legal', title: 'Flow docs', purpose: 'How data flows through the product.', access: 'public' },
  '/docs/mcp': { group: 'Docs & legal', title: 'MCP server', purpose: 'How to connect Claude, ChatGPT or Cursor to the myjunto MCP tools.', access: 'public' },
  '/privacy': { group: 'Docs & legal', title: 'Privacy', purpose: 'Privacy policy.', access: 'public' },
  '/terms': { group: 'Docs & legal', title: 'Terms', purpose: 'Terms of service.', access: 'public' },
  '/style': { group: 'Docs & legal', title: 'Style guide', purpose: 'Design-system reference.', access: 'public' },

  '/admin': { group: 'Admin', title: 'Admin home', purpose: 'Costs, users, data, trading ops.', access: 'admin' },
  '/admin/analytics': { group: 'Admin', title: 'Traffic', purpose: 'Visitors, funnel, referrers.', access: 'admin' },
  '/admin/backlog': { group: 'Admin', title: 'Backlog', purpose: 'Work queue / proposals.', access: 'admin' },
  '/admin/creators': { group: 'Admin', title: 'Creators', purpose: 'Creator / revenue-share view.', access: 'admin' },
  '/admin/distribution': { group: 'Admin', title: 'Distribution', purpose: 'Tweet / distribution pipeline.', access: 'admin' },
  '/admin/papertrade': { group: 'Admin', title: 'Papertrade', purpose: 'PAPER farming bot status.', access: 'admin' },
  '/admin/sources': { group: 'Admin', title: 'Sources admin', purpose: 'Add / track sources, reporter flags.', access: 'admin' },
  '/admin/sitemap': { group: 'Admin', title: 'Sitemap', purpose: 'This page: every route and how they connect.', access: 'admin' },

  '/credits': { group: 'Redirect aliases', title: 'Credits', purpose: 'Redirects to settings.', access: 'alias' },
  '/newsletters': { group: 'Redirect aliases', title: 'Newsletters', purpose: 'Redirects to /explore.', access: 'alias' },
  '/signal': { group: 'Redirect aliases', title: 'Signal', purpose: 'Redirects home (Signal product switcher target).', access: 'alias' },
  '/today': { group: 'Redirect aliases', title: 'Today', purpose: 'Redirects to dashboard.', access: 'alias' },
};
