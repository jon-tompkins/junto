#!/usr/bin/env python3
"""Memetics v0 backtest: does a peer-relative valuation premium predict who falls hardest
after a sector rolls over?

For each historical sector rollover:
  1. Flip date = first day the sector ETF's production phase (src/lib/technicals/phase.ts) goes
     rolling_over/dropping and doesn't get back to running/breaking_out for 40 sessions.
  2. On the flip date, point-in-time fundamentals from SEC XBRL (only facts FILED before the date):
     TTM revenue, yoy growth, gross margin, cash, debt, shares → EV/Sales.
  3. Premium = residual of log(EV/S) regressed on growth + gross margin across the sector's names
     (what peers with the same numbers trade at). Expansion = 12m change in log(EV/S) vs sector median.
     Score = 2/3 z(premium) + 1/3 z(expansion). (Attention, the 3rd v0 leg, has no history before
     myjunto's own data, so it can't be backtested here.)
  4. Outcome: forward return over 63/126/252 sessions minus the sector ETF.
Reports Spearman(score, fwd excess) (want negative), top-minus-bottom quintile, vs baselines
(raw EV/S, 12m momentum).

  python3 scripts/memetics/backtest.py            # uses cache in $MEMETICS_CACHE
Caveats: survivorship (acquired/delisted names missing from SEC ticker map / Yahoo), US filers only.
"""
import json, math, os, subprocess, sys, time, urllib.request
from datetime import datetime, timedelta, timezone

import numpy as np

CACHE = os.environ.get('MEMETICS_CACHE', '/home/ubuntu/.openclaw/workspace/state/memetics')
os.makedirs(CACHE, exist_ok=True)
UA_SEC = 'memetics-backtest research@example.org'
REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

EVENTS = [
    dict(name='Software 2021', etf='IGV', window=('2021-06-01', '2022-06-30'), names=
         'SNOW DDOG NET ZS CRWD OKTA MDB TWLO ZM DOCU SHOP U PLTR ASAN BILL HUBS NOW CRM ADBE WDAY TEAM DT ESTC FSLY APPN PATH S CFLT GTLB TTD VEEV PANW FTNT ORCL MSFT INTU ADSK PAYC AI SMAR BOX DBX FROG PD RNG FIVN NCNO APPF QLYS TENB CYBR PCTY'.split()),
    dict(name='EV 2021', etf='DRIV', window=('2021-06-01', '2022-06-30'), names=
         'TSLA RIVN LCID GOEV NKLA WKHS CHPT BLNK QS F GM PLUG BE EVGO LEV HYLN XOS SOLO FFIE ARVL PTRA LAZR LIDR OUST INVZ MVIS VLDR STEM ALB LAC LTHM SQM PLL'.split()),
    dict(name='Semis 2022', etf='SMH', window=('2021-10-01', '2022-09-30'), names=
         'NVDA AMD AVGO QCOM TXN INTC MU AMAT LRCX KLAC ADI MRVL NXPI MCHP ON MPWR TER ENTG SWKS QRVO WOLF LSCC SITM AMBA SLAB POWI ALGM CRUS SYNA DIOD AOSL MTSI SMTC FORM ACLS ONTO COHU UCTT ICHR'.split()),
    dict(name='Solar 2023', etf='TAN', window=('2022-10-01', '2024-06-30'), names=
         'ENPH SEDG FSLR RUN NOVA ARRY SHLS MAXN CSIQ SPWR FTCI NXT STEM BE CWEN AY HASI SUNW SPRU PEGY ORA'.split()),
    dict(name='Semis 2024', etf='SMH', window=('2024-03-01', '2025-04-30'), names=
         'NVDA AMD AVGO QCOM TXN INTC MU AMAT LRCX KLAC ADI MRVL NXPI MCHP ON MPWR TER ENTG SWKS QRVO WOLF LSCC SITM AMBA SLAB POWI ALGM CRUS SYNA DIOD AOSL MTSI SMTC FORM ACLS ONTO COHU UCTT ICHR ARM CRDO ALAB'.split()),
    dict(name='Crypto miners 2024', etf='WGMI', window=('2023-12-01', '2024-12-31'), names=
         'MARA RIOT CLSK CIFR HUT WULF BTBT CORZ ARBK GREE SDIG IREN BTDR BITF HIVE MSTR COIN APLD'.split()),
    dict(name='Software 2025', etf='IGV', window=('2025-01-15', '2025-12-31'), names=
         'SNOW DDOG NET ZS CRWD OKTA MDB TWLO ZM DOCU SHOP U PLTR ASAN BILL HUBS NOW CRM ADBE WDAY TEAM DT ESTC FSLY APPN PATH S CFLT GTLB TTD VEEV PANW FTNT ORCL MSFT INTU ADSK PAYC AI SMAR BOX DBX FROG PD RNG FIVN NCNO APPF QLYS TENB CYBR PCTY IOT RBRK'.split()),
]
HORIZONS = [63, 126, 252]

def get(url, ua='Mozilla/5.0', tries=4):
    for a in range(tries):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': ua, 'Accept': 'application/json'})
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.loads(r.read())
        except urllib.error.HTTPError as e:
            if e.code == 404: return None
            time.sleep(2 * (a + 1))
        except Exception:
            time.sleep(2 * (a + 1))
    return None

def cached(name, fn):
    p = os.path.join(CACHE, name)
    if os.path.exists(p):
        return json.load(open(p))
    v = fn()
    if v is not None:
        json.dump(v, open(p, 'w'))
    return v

# ---------- prices (Yahoo, split-aware) ----------
def prices(t):
    def fetch():
        j = get(f'https://query1.finance.yahoo.com/v8/finance/chart/{t}?period1=1514764800&period2={int(time.time())}&interval=1d&events=split')
        if not j or not j.get('chart', {}).get('result'): return None
        r = j['chart']['result'][0]
        if not r.get('timestamp'): return None
        d = [datetime.fromtimestamp(s, timezone.utc).strftime('%Y-%m-%d') for s in r['timestamp']]
        splits = [(datetime.fromtimestamp(int(k), timezone.utc).strftime('%Y-%m-%d'), v['numerator'] / v['denominator'])
                  for k, v in (r.get('events', {}).get('splits') or {}).items()]
        return dict(d=d, c=r['indicators']['quote'][0]['close'], a=r['indicators']['adjclose'][0]['adjclose'], splits=splits)
    return cached(f'px_{t}.json', fetch)

def idx_on(px, date):
    """index of last session <= date"""
    i = None
    for k, d in enumerate(px['d']):
        if d <= date: i = k
        else: break
    return i

def raw_close(px, i):
    """Yahoo 'close' is split-adjusted retroactively; undo splits after this session."""
    c = px['c'][i]
    if c is None: return None
    for d, ratio in px['splits']:
        if d > px['d'][i]: c *= ratio
    return c

# ---------- SEC fundamentals ----------
REV = ['RevenueFromContractWithCustomerExcludingAssessedTax', 'Revenues', 'SalesRevenueNet',
       'RevenueFromContractWithCustomerIncludingAssessedTax', 'SalesRevenueGoodsNet']
GP = ['GrossProfit']
COGS = ['CostOfRevenue', 'CostOfGoodsAndServicesSold', 'CostOfGoodsSold']
CASH = ['CashAndCashEquivalentsAtCarryingValue', 'CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents']
STI = ['ShortTermInvestments', 'MarketableSecuritiesCurrent', 'AvailableForSaleSecuritiesDebtSecuritiesCurrent']
DEBT = ['LongTermDebt', 'LongTermDebtNoncurrent', 'ConvertibleNotesPayable', 'ConvertibleDebtNoncurrent',
        'LongTermDebtAndCapitalLeaseObligations', 'SeniorNotes']
SHARES_DEI = ['EntityCommonStockSharesOutstanding']
SHARES_GAAP = ['CommonStockSharesOutstanding', 'WeightedAverageNumberOfDilutedSharesOutstanding']

def cik_map():
    return cached('sec_tickers.json', lambda: {v['ticker']: v['cik_str'] for v in get('https://www.sec.gov/files/company_tickers.json', UA_SEC).values()})

def facts(t):
    """Trimmed companyfacts: only the tags we use, USD/shares units, each [start,end,val,filed,form]."""
    def fetch():
        cik = cik_map().get(t)
        if not cik: return None
        j = get(f'https://data.sec.gov/api/xbrl/companyfacts/CIK{int(cik):010d}.json', UA_SEC)
        time.sleep(0.15)
        if not j: return None
        out = {}
        for ns in ('us-gaap', 'dei', 'ifrs-full'):
            for tag, body in (j.get('facts', {}).get(ns) or {}).items():
                if tag not in REV + GP + COGS + CASH + STI + DEBT + SHARES_DEI + SHARES_GAAP + ['Revenue']: continue
                for unit, rows in body['units'].items():
                    if unit not in ('USD', 'shares'): continue
                    out.setdefault(tag, []).extend([[r.get('start'), r['end'], r['val'], r['filed'], r.get('form', '')] for r in rows])
        return out
    return cached(f'sec_{t}.json', fetch)

def dur_days(s, e):
    return (datetime.fromisoformat(e) - datetime.fromisoformat(s)).days

def quarterly(f, tags, asof):
    """Quarter values by period end, from facts filed <= asof, merged across tags (companies switch
    revenue tags over time; earlier tag in `tags` wins on overlap). Q4 derived as FY − 3 quarters."""
    q, fy = {}, {}
    for pri, tag in enumerate(tags):
        for s_, e, v, filed, form in f.get(tag, []):
            if not s_ or filed > asof: continue
            dd = dur_days(s_, e)
            slot = q if 80 <= dd <= 100 else fy if 350 <= dd <= 380 else None
            if slot is None: continue
            key = (-pri, filed)  # higher priority tag first, then latest filing (restatements)
            if e not in slot or key > slot[e][0]: slot[e] = (key, v)
    qv = {e: v for e, (_, v) in q.items()}
    for e, (_, v) in fy.items():
        if e in qv: continue
        end = datetime.fromisoformat(e)
        inside = sorted(x for x in q if 0 < (end - datetime.fromisoformat(x)).days < 300)
        if len(inside) >= 3:
            qv[e] = v - sum(qv[x] for x in inside[-3:])
    return qv

def ttm(qv, lag=0):
    ends = sorted(qv)
    if len(ends) < 4 + lag: return None, None
    sel = ends[len(ends) - 4 - lag: len(ends) - lag]
    # require the 4 quarters to span roughly a year
    if dur_days(sel[0], sel[-1]) > 300: return None, None
    return sum(qv[e] for e in sel), sel[-1]

def instant(f, tags, asof, horizon_days=200):
    cands = []
    for tag in tags:
        for s, e, v, filed, form in f.get(tag, []):
            if filed <= asof and (datetime.fromisoformat(asof) - datetime.fromisoformat(e)).days <= horizon_days:
                cands.append((e, filed, v, tag))
    if not cands: return None
    e = max(c[0] for c in cands)
    same = [c for c in cands if c[0] == e]
    return max(same, key=lambda c: c[1])[2]

def fundamentals(t, asof):
    f = facts(t)
    if not f: return None
    rev_q = quarterly(f, REV + ['Revenue'], asof)
    rev, last_end = ttm(rev_q)
    rev_prev, _ = ttm(rev_q, lag=4)
    if not rev or rev <= 0: return None
    if (datetime.fromisoformat(asof) - datetime.fromisoformat(last_end)).days > 200: return None
    gp_q = quarterly(f, GP, asof)
    gp, gp_end = ttm(gp_q)
    if gp is None or gp_end != last_end:
        cogs, c_end = ttm(quarterly(f, COGS, asof))
        gp = rev - cogs if cogs is not None and c_end == last_end else None
    cash = (instant(f, CASH, asof) or 0) + (instant(f, STI, asof) or 0)
    debt = max([instant(f, [d], asof) or 0 for d in DEBT])
    sh = instant(f, SHARES_DEI, asof, 150) or instant(f, SHARES_GAAP, asof, 200)
    if not sh: return None
    return dict(rev=rev, growth=(rev / rev_prev - 1) if rev_prev and rev_prev > 0 else None,
                gm=(gp / rev) if gp is not None else None, cash=cash, debt=debt, shares=sh)

def ev_sales(t, px, date):
    i = idx_on(px, date)
    if i is None: return None
    fu = fundamentals(t, date)
    if not fu: return None
    p = raw_close(px, i)
    if not p: return None
    mcap = p * fu['shares']
    ev = mcap + fu['debt'] - fu['cash']
    if ev <= 0 or mcap < 50e6: return None
    return dict(evs=ev / fu['rev'], mcap=mcap, **fu)

# ---------- events ----------
def flip_dates(etf, window):
    def fetch():
        out = subprocess.run(['npx', 'tsx', 'scripts/memetics/phases.ts', etf, window[0], window[1]],
                             cwd=REPO, capture_output=True, text=True, timeout=180)
        return json.loads(out.stdout)
    rows = cached(f'phase_{etf}_{window[0]}_{window[1]}.json', fetch)
    down, up = {'rolling_over', 'dropping'}, {'running', 'breaking_out'}
    flips = []
    for k, r in enumerate(rows):
        if r['phase'] in down and k > 0 and rows[k - 1]['phase'] not in down:
            nxt = rows[k + 1:k + 41]
            if len(nxt) >= 20 and not any(x['phase'] in up for x in nxt):
                flips.append(r['d'])
    return flips

def z(a):
    a = np.asarray(a, float)
    m, s = np.nanmean(a), np.nanstd(a)
    return (a - m) / s if s > 0 else a * 0

def spearman(x, y):
    x, y = np.asarray(x, float), np.asarray(y, float)
    ok = ~(np.isnan(x) | np.isnan(y))
    if ok.sum() < 5: return float('nan')
    rx = np.argsort(np.argsort(x[ok])); ry = np.argsort(np.argsort(y[ok]))
    return float(np.corrcoef(rx, ry)[0, 1])

def quint_spread(score, ret):
    s, r = np.asarray(score, float), np.asarray(ret, float)
    ok = ~(np.isnan(s) | np.isnan(r))
    s, r = s[ok], r[ok]
    if len(s) < 10: return float('nan'), float('nan'), float('nan')
    o = np.argsort(s); q = max(2, len(s) // 5)
    top, bot = r[o[-q:]].mean(), r[o[:q]].mean()
    return float(top), float(bot), float(top - bot)

def fwd(px, date, h):
    i = idx_on(px, date)
    if i is None or i + h >= len(px['a']): return None
    a0, a1 = px['a'][i], px['a'][i + h]
    return (a1 / a0 - 1) if a0 and a1 else None

def run_event(ev, flip, offset_days=0):
    date = (datetime.fromisoformat(flip) + timedelta(days=offset_days)).strftime('%Y-%m-%d')
    year_ago = (datetime.fromisoformat(date) - timedelta(days=365)).strftime('%Y-%m-%d')
    etf_px = prices(ev['etf'])
    rows = []
    for t in sorted(set(ev['names'])):
        px = prices(t)
        if not px: continue
        now = ev_sales(t, px, date)
        if not now or now['growth'] is None: continue
        then = ev_sales(t, px, year_ago)
        r = dict(t=t, **now, evs_then=then['evs'] if then else None)
        r['mom12'] = fwd(px, year_ago, len([d for d in px['d'] if year_ago < d <= date]))
        for h in HORIZONS:
            fr, fe = fwd(px, date, h), fwd(etf_px, date, h)
            r[f'x{h}'] = (fr - fe) if fr is not None and fe is not None else None
        rows.append(r)
    if len(rows) < 8: return dict(name=ev['name'], flip=flip, date=date, n=len(rows), rows=rows)
    # premium: OLS log(EV/S) ~ growth + gross margin (gm missing → sector median)
    gms = [r['gm'] for r in rows if r['gm'] is not None]
    med_gm = float(np.median(gms)) if gms else 0.5
    X = np.array([[1, min(max(r['growth'], -0.5), 2.0), min(max(r['gm'] if r['gm'] is not None else med_gm, -0.5), 1.0)] for r in rows])
    y = np.log([r['evs'] for r in rows])
    beta, *_ = np.linalg.lstsq(X, y, rcond=None)
    prem = y - X @ beta
    exp = np.array([math.log(r['evs'] / r['evs_then']) if r['evs_then'] else np.nan for r in rows])
    exp = exp - np.nanmedian(exp)
    zexp = np.nan_to_num(z(exp))
    score = (2 / 3) * z(prem) + (1 / 3) * zexp
    for k, r in enumerate(rows):
        r.update(premium=float(prem[k]), expansion=None if np.isnan(exp[k]) else float(exp[k]), score=float(score[k]))
    return dict(name=ev['name'], flip=flip, date=date, n=len(rows), beta=beta.tolist(), rows=rows)

def evaluate(res):
    rows = res['rows']
    out = {}
    for label, key in [('score', 'score'), ('premium', 'premium'), ('expansion', 'expansion'), ('raw EV/S', 'evs'), ('12m momentum', 'mom12')]:
        s = [r.get(key) if r.get(key) is not None else np.nan for r in rows]
        if key == 'evs': s = [math.log(x) if x == x else np.nan for x in s]
        out[label] = {h: (spearman(s, [r[f'x{h}'] if r[f'x{h}'] is not None else np.nan for r in rows]),
                          *quint_spread(s, [r[f'x{h}'] if r[f'x{h}'] is not None else np.nan for r in rows])) for h in HORIZONS}
    return out

def main():
    offset = int(sys.argv[1]) if len(sys.argv) > 1 else 0
    all_res = []
    for ev in EVENTS:
        flips = flip_dates(ev['etf'], ev['window'])
        if not flips: print(f"{ev['name']}: no flip found in {ev['window']}"); continue
        for flip in flips:
          res = run_event(ev, flip, offset)
          all_res.append(res)
          print(f"\n== {res['name']} ({ev['etf']}) flip {res['flip']} scored {res['date']} n={res['n']}")
          if res['n'] < 8: continue
          top = sorted(res['rows'], key=lambda r: -r['score'])[:5]
          fmt = lambda v: 'n/a' if v is None else f'{v*100:+.0f}%'
          print('  most memetic: ' + ', '.join(f"{r['t']} {r['evs']:.1f}x g{r['growth']*100:.0f}% 6m {fmt(r['x126'])}" for r in top))
          for label, hs in evaluate(res).items():
              print(f"  {label:13s} " + '  '.join(f"{h}d ρ{v[0]:+.2f} top-bot {v[3]*100:+.0f}pp" for h, v in hs.items()))
    # pooled: within-event ranks so events are comparable
    print('\n== pooled (within-event percentile ranks)')
    for label, key in [('score', 'score'), ('premium', 'premium'), ('expansion', 'expansion'), ('raw EV/S', 'evs'), ('12m momentum', 'mom12')]:
        parts = []
        for h in HORIZONS:
            S, R = [], []
            for res in all_res:
                if res['n'] < 8: continue
                rows = [r for r in res['rows'] if r.get(key) is not None and r[f'x{h}'] is not None]
                if len(rows) < 5: continue
                s = np.argsort(np.argsort([r[key] for r in rows])) / (len(rows) - 1)
                x = np.array([r[f'x{h}'] for r in rows]); x = x - np.median(x)
                S.extend(s); R.extend(x)
            S, R = np.array(S), np.array(R)
            if len(S) < 10: continue
            top, bot = R[S >= 0.8].mean(), R[S <= 0.2].mean()
            parts.append(f"{h}d n={len(S)} ρ{spearman(S, R):+.2f} top20% {top*100:+.0f}pp bot20% {bot*100:+.0f}pp")
        print(f"  {label:13s} " + '  '.join(parts))
    json.dump(all_res, open(os.path.join(CACHE, f'results_offset{offset}.json'), 'w'), default=float)

if __name__ == '__main__':
    main()
