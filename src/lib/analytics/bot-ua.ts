const BOT_UA = /bot|crawl|spider|slurp|bingpreview|facebookexternalhit|embedly|quora|pinterest|preview|monitor|curl|wget|python-requests|headless|lightpanda|lighthouse|gptbot|claudebot|vercel-screenshot|whatsapp|telegrambot|discordbot|slackbot/i;

// From Nov 26 2026 a JS-running crawler hit ~2,600 ticker/analyst pages in a week, one
// view per cookie, rotating desktop user agents frozen at Chrome 99-120 / Firefox 120-121.
// Real desktop browsers auto-update, so anything this old is treated as automated.
// Mobile is exempt: old phones and in-app webviews do get stuck on old engines.
const MAX_STALE_DESKTOP_VERSION = 121;

export function isBotUserAgent(ua: string): boolean {
  if (BOT_UA.test(ua)) return true;
  if (/Mobile|Android|iPhone|iPad/i.test(ua)) return false;
  const m = ua.match(/(?:Chrome|Firefox)\/(\d+)/);
  return m !== null && Number(m[1]) <= MAX_STALE_DESKTOP_VERSION;
}
