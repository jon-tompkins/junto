// Benchmarks the phase engine always covers, and the map from a company's
// Nasdaq sector/industry labels to the ETF that stands in for that tier.

export interface Benchmark {
  ticker: string;
  label: string;
  tier: 'market' | 'sector' | 'industry';
}

export const MARKET: Benchmark[] = [
  { ticker: 'SPY', label: 'S&P 500', tier: 'market' },
  { ticker: 'QQQ', label: 'Nasdaq 100', tier: 'market' },
  { ticker: 'IWM', label: 'Russell 2000', tier: 'market' },
  { ticker: 'BTC', label: 'Bitcoin', tier: 'market' },
];

export const SECTORS: Benchmark[] = [
  { ticker: 'XLK', label: 'Technology', tier: 'sector' },
  { ticker: 'XLC', label: 'Communication', tier: 'sector' },
  { ticker: 'XLY', label: 'Consumer Discretionary', tier: 'sector' },
  { ticker: 'XLP', label: 'Consumer Staples', tier: 'sector' },
  { ticker: 'XLF', label: 'Financials', tier: 'sector' },
  { ticker: 'XLV', label: 'Health Care', tier: 'sector' },
  { ticker: 'XLI', label: 'Industrials', tier: 'sector' },
  { ticker: 'XLE', label: 'Energy', tier: 'sector' },
  { ticker: 'XLB', label: 'Materials', tier: 'sector' },
  { ticker: 'XLU', label: 'Utilities', tier: 'sector' },
  { ticker: 'XLRE', label: 'Real Estate', tier: 'sector' },
];

export const INDUSTRIES: Benchmark[] = [
  { ticker: 'SMH', label: 'Semiconductors', tier: 'industry' },
  { ticker: 'IGV', label: 'Software', tier: 'industry' },
  { ticker: 'CIBR', label: 'Cybersecurity', tier: 'industry' },
  { ticker: 'XBI', label: 'Biotech', tier: 'industry' },
  { ticker: 'IHI', label: 'Medical Devices', tier: 'industry' },
  { ticker: 'KRE', label: 'Regional Banks', tier: 'industry' },
  { ticker: 'KBE', label: 'Banks', tier: 'industry' },
  { ticker: 'IAI', label: 'Brokers & Exchanges', tier: 'industry' },
  { ticker: 'XOP', label: 'Oil & Gas E&P', tier: 'industry' },
  { ticker: 'OIH', label: 'Oil Services', tier: 'industry' },
  { ticker: 'GDX', label: 'Gold Miners', tier: 'industry' },
  { ticker: 'XME', label: 'Metals & Mining', tier: 'industry' },
  { ticker: 'URA', label: 'Uranium', tier: 'industry' },
  { ticker: 'TAN', label: 'Solar', tier: 'industry' },
  { ticker: 'ITA', label: 'Aerospace & Defense', tier: 'industry' },
  { ticker: 'JETS', label: 'Airlines', tier: 'industry' },
  { ticker: 'IYT', label: 'Transports', tier: 'industry' },
  { ticker: 'ITB', label: 'Homebuilders', tier: 'industry' },
  { ticker: 'XRT', label: 'Retail', tier: 'industry' },
  { ticker: 'IBUY', label: 'Online Retail', tier: 'industry' },
  { ticker: 'SOCL', label: 'Social Media', tier: 'industry' },
  { ticker: 'BOTZ', label: 'Robotics & AI', tier: 'industry' },
  { ticker: 'UFO', label: 'Space', tier: 'industry' },
  { ticker: 'PAVE', label: 'Infrastructure', tier: 'industry' },
  { ticker: 'KWEB', label: 'China Internet', tier: 'industry' },
  { ticker: 'BLOK', label: 'Crypto Equities', tier: 'industry' },
  { ticker: 'GLD', label: 'Gold', tier: 'industry' },
  { ticker: 'SLV', label: 'Silver', tier: 'industry' },
  { ticker: 'USO', label: 'Crude Oil', tier: 'industry' },
  { ticker: 'TLT', label: 'Long Treasuries', tier: 'industry' },
];

export const BENCHMARKS: Benchmark[] = [...MARKET, ...SECTORS, ...INDUSTRIES];
export const BENCHMARK_BY_TICKER = new Map(BENCHMARKS.map((b) => [b.ticker, b]));

// Nasdaq's sector labels → SPDR sector ETF.
const SECTOR_ETF: Record<string, string> = {
  technology: 'XLK',
  telecommunications: 'XLC',
  'consumer discretionary': 'XLY',
  'consumer staples': 'XLP',
  finance: 'XLF',
  'health care': 'XLV',
  industrials: 'XLI',
  energy: 'XLE',
  'basic materials': 'XLB',
  utilities: 'XLU',
  'real estate': 'XLRE',
};

// First match wins; tested against Nasdaq's (SIC-style) industry string.
const INDUSTRY_RULES: Array<[RegExp, string]> = [
  [/semiconductor/i, 'SMH'],
  [/software|edp services|computer communications|internet/i, 'IGV'],
  [/biolog|pharmaceutical prep|in vitro|biotech/i, 'XBI'],
  [/medical|surgical|dental|ophthalmic|electromedical/i, 'IHI'],
  [/savings institution|major banks|commercial banks/i, 'KBE'],
  [/investment bankers|brokers|finance: consumer services|stock exchange/i, 'IAI'],
  [/oil & gas production|integrated oil|crude/i, 'XOP'],
  [/oilfield|oil refining|natural gas distribution/i, 'OIH'],
  [/precious metals|gold/i, 'GDX'],
  [/metal mining|steel|aluminum|mining/i, 'XME'],
  [/aerospace|military|ordnance/i, 'ITA'],
  [/air freight|airline/i, 'JETS'],
  [/trucking|railroad|marine transport/i, 'IYT'],
  [/homebuilding|residential construction/i, 'ITB'],
  [/catalog|direct mail|internet retail/i, 'IBUY'],
  [/retail/i, 'XRT'],
];

export function sectorEtf(sector: string | null | undefined): string | null {
  return sector ? SECTOR_ETF[sector.trim().toLowerCase()] ?? null : null;
}

export function industryEtf(industry: string | null | undefined): string | null {
  if (!industry) return null;
  for (const [re, etf] of INDUSTRY_RULES) if (re.test(industry)) return etf;
  return null;
}
