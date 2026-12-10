import json,html,datetime as dt,collections,statistics as st,csv
NOW=dt.datetime(2026,12,10,tzinfo=dt.timezone.utc)
STABLE={'USDT','USDC','DAI','USDE','FDUSD','PYUSD','USD','TUSD','USDS'};CAP=75
P=lambda s: dt.datetime.fromisoformat(s.replace('Z','+00:00')) if 'T' in s else dt.datetime.fromisoformat(s+'T00:00:00+00:00')
raw=json.load(open('raw.json')); R={o['id']:o for o in json.load(open('../rank.json'))['all']}


# crude crypto set from benchmark: if benchmark_return equals btc... just label from data later
E=html.escape
def f(v,d=1,pct=True):
    if v is None: return '—'
    return (f"{v:+.{d}f}%" if pct else f"{v:,.{d if abs(v)<100 else 2}f}")
rows_csv=[]; sections=[]; summary=[]
for sid,v in raw.items():
    h=v['handle']; inc=[]; exc=collections.defaultdict(list)
    for c in v['outcomes']:
        tw=c.get('_tweet')
        base=dict(kind='closed',ticker=c['ticker'],stance=c['stance'],entry=c['entry_date'][:10],entry_px=c.get('entry_price'),end=(c['exit_date'] or '')[:10],end_px=c.get('exit_price'),ret=c['return_pct'],bm=c.get('benchmark_return_pct'),alpha=c['alpha_pct'],reason_close=c.get('close_reason'),pre=c.get('pre_move_pct'),z=c.get('pre_move_z'),tweet=tw)
        base['days']=(P(c['exit_date'])-P(c['entry_date'])).days if c['exit_date'] else None
        r=None
        if c['outcome']=='unscored': r='unscored by pipeline (no price / theme)'
        elif c['alpha_pct'] is None: r='no benchmark → no alpha'
        elif c['is_reaction']: r='reaction (chased a move already underway)'
        elif c['ticker'] in STABLE: r='stablecoin'
        elif base['days']<30: r='held < 30 days'
        elif base['days']>180: r='held > 180 days'
        (exc[r].append(base) if r else inc.append(dict(base,w=1.0)))
    for p in v['positions']:
        tw=p.get('_tweet'); e=p.get('entry_at') or p.get('since')
        base=dict(kind='open',ticker=p['ticker'],stance=p['stance'],entry=(e or '')[:10],entry_px=p.get('entry_price'),end=(p.get('marked_at') or '')[:10],end_px=p.get('mark_price'),ret=p.get('mark_return_pct'),bm=p.get('benchmark_return_pct'),alpha=p.get('mark_alpha_pct'),pre=p.get('pre_move_pct'),z=p.get('pre_move_z'),tweet=tw,note=p.get('note'))
        base['days']=(NOW-P(e)).days if e else None
        r=None
        if p.get('mark_alpha_pct') is None: r='open, not priced (theme/sector/unpriceable)'
        elif p.get('is_reaction'): r='reaction (chased a move already underway)'
        elif p['ticker'] in STABLE: r='stablecoin'
        elif base['days'] is None: r='no entry date'
        elif base['days']<30: r='open < 30 days'
        elif base['days']>180: r='open > 180 days'
        (exc[r].append(base) if r else inc.append(dict(base,w=0.5)))
    for c in inc: c['capped']=max(-CAP,min(CAP,c['alpha'])); c['contrib']=c['capped']*c['w']
    n=len(inc); W=sum(c['w'] for c in inc); mean=sum(c['contrib'] for c in inc)/W
    gains=sum(c['contrib'] for c in inc if c['capped']>0); losses=-sum(c['contrib'] for c in inc if c['capped']<0)
    bestc=max(inc,key=lambda c:c['capped']); pf=gains/losses if losses else 99; pfx=(gains-bestc['contrib'])/losses if losses else 99
    months=collections.defaultdict(float)
    for c in inc: months[c['entry'][:7]]+=c['contrib']
    pm=sum(1 for x in months.values() if x>0); hit=sum(c['w'] for c in inc if c['capped']>0)/W
    score=mean*n/(n+8)
    chk=R[sid]; assert abs(chk['mean_alpha']-round(mean,2))<0.02 and chk['n']==n, (h,chk['mean_alpha'],mean,chk['n'],n)
    # flags
    flags=[]
    sharepos=bestc['contrib']/gains if gains else 0
    if sharepos>0.35: flags.append(f"Best call ({bestc['ticker']} {bestc['stance']}, {f(bestc['capped'])}) is {sharepos:.0%} of all gains.")
    zero=[c for c in inc if c['ticker'] in ('BTC','SPY') ]
    if zero: flags.append(f"{len(zero)} call(s) on the benchmark itself ({', '.join(sorted({c['ticker'] for c in zero}))}): alpha is ~0 by construction, so these only dilute.")
    capped=[c for c in inc if abs(c['alpha'])>CAP]
    if capped: flags.append(f"{len(capped)} call(s) hit the ±{CAP}% cap: "+', '.join(f"{c['ticker']} {f(c['alpha'])}" for c in capped))
    big=[c for c in inc if c['ret'] is not None and abs(c['ret'])>60]
    if big: flags.append("Large moves worth eyeballing the prices on: "+', '.join(f"{c['ticker']} {f(c['ret'])}" for c in big))
    notw=sum(1 for c in inc if not c['tweet'])
    if notw: flags.append(f"{notw}/{n} counted calls: couldn't auto-match a source tweet (±2 days, ticker in text). Doesn't mean the call is wrong, just unverified here.")
    dup=collections.Counter((c['ticker'],c['stance']) for c in inc); d2=[f"{t} {s} ×{k}" for (t,s),k in dup.items() if k>1]
    if d2: flags.append("Same ticker+stance counted more than once (re-entries after flips/stales): "+', '.join(d2))
    summary.append((h,n,W,mean,hit,pf,pfx,pm,len(months),score,sum(len(x) for x in exc.values())))
    def trow(c,show_contrib=True):
        tw=c['tweet']; link=f'<a href="https://x.com/{h}/status/{tw["twitter_id"]}" target=_blank>{E(tw["posted_at"][:10])}</a> <span class=tw>{E((tw["content"] or "")[:180])}</span>' if tw else '<span class=dim>no match</span>'
        cls='pos' if (c.get('capped',c['alpha']) or 0)>0 else 'neg'
        rr=f"<td>{E(c['ticker'])}</td><td>{c['stance']}</td><td>{c['kind']}{' ('+c['reason_close']+')' if c.get('reason_close') else ''}</td><td>{c['entry']}</td><td class=n>{f(c['entry_px'],2,False)}</td><td>{c['end']}</td><td class=n>{f(c['end_px'],2,False)}</td><td class=n>{c['days'] if c['days'] is not None else '—'}</td><td class=n>{f(c['ret'])}</td><td class=n>{f(c['bm'])}</td><td class='n {cls}'>{f(c['alpha'])}</td>"
        if show_contrib: rr+=f"<td class=n>{c['w']}</td><td class='n {cls}'>{f(c['contrib'],2)}</td>"
        rr+=f"<td class=n>{f(c['pre']) if c.get('pre') is not None else '—'}{' z'+format(c['z'],'.1f') if c.get('z') is not None else ''}</td><td class=twc>{link}</td>"
        return '<tr>'+rr+'</tr>'
    hdr="<tr><th>Ticker</th><th>Stance</th><th>Type</th><th>Entry</th><th>Entry px</th><th>Exit/mark</th><th>Exit/mark px</th><th>Days</th><th>Return</th><th>Bench</th><th>Alpha</th>{}<th>Pre-move 5d</th><th>Source tweet</th></tr>"
    inc.sort(key=lambda c:c['entry'])
    mrows=''.join(f"<tr><td>{m}</td><td class='n {'pos' if x>0 else 'neg'}'>{f(x,2)}</td></tr>" for m,x in sorted(months.items()))
    exch=''.join(f"<details><summary>{E(r)} — {len(cs)}</summary><table>{hdr.format('')}{''.join(trow(c,False) for c in sorted(cs,key=lambda c:c['entry']))}</table></details>" for r,cs in sorted(exc.items(),key=lambda x:-len(x[1])))
    sections.append(f"""<section id="{h}"><h2>@{h} <a class=dim href="https://x.com/{h}" target=_blank>x.com/{h}</a></h2>
<div class=grid><div class=math>
<b>Inputs:</b> {len(v['outcomes'])} closed call records + {len(v['positions'])} open positions in the DB → <b>{n} counted</b> ({sum(1 for c in inc if c['kind']=='closed')} closed @1.0, {sum(1 for c in inc if c['kind']=='open')} open @0.5), {sum(len(x) for x in exc.values())} excluded.<br>
<b>Weighted mean alpha</b> = Σ(capped alpha × weight) / Σweight = {sum(c['contrib'] for c in inc):.2f} / {W:.1f} = <b>{mean:+.2f}%</b><br>
<b>Score</b> = mean × n/(n+8) = {mean:.2f} × {n}/{n+8} = <b>{score:.2f}</b> (shrinks small samples)<br>
<b>Profit factor</b> = gains / losses = {gains:.1f} / {losses:.1f} = <b>{pf:.2f}</b> (need ≥1.5) · without best call ({E(bestc['ticker'])}): ({gains:.1f}−{bestc['contrib']:.1f})/{losses:.1f} = <b>{pfx:.2f}</b> (need ≥1.1)<br>
<b>Months positive</b> (by entry month, weighted sum) = {pm}/{len(months)} = <b>{pm/len(months):.0%}</b> (need ≥50%) · <b>Hit rate</b> (weighted, alpha&gt;0) = {hit:.0%} (not a gate)
</div><table class=months><tr><th>Entry month</th><th>Σ contrib</th></tr>{mrows}</table></div>
{('<div class=flags><b>Validation flags</b><ul>'+''.join('<li>'+E(x)+'</li>' for x in flags)+'</ul></div>') if flags else ''}
<h3>Counted calls ({n})</h3><div class=scroll><table>{hdr.format('<th>Wt</th><th>Contrib</th>')}{''.join(trow(c) for c in inc)}</table></div>
<h3>Excluded ({sum(len(x) for x in exc.values())})</h3>{exch}</section>""")
    for c in inc+[dict(x,excluded=r) for r,cs in exc.items() for x in cs]:
        rows_csv.append(dict(handle=h,counted='no' if c.get('excluded') else 'yes',excluded_reason=c.get('excluded',''),kind=c['kind'],ticker=c['ticker'],stance=c['stance'],entry_date=c['entry'],entry_price=c['entry_px'],exit_or_mark_date=c['end'],exit_or_mark_price=c['end_px'],days=c['days'],return_pct=c['ret'],benchmark_return_pct=c['bm'],alpha_pct=c['alpha'],capped_alpha=c.get('capped'),weight=c.get('w'),contribution=c.get('contrib'),pre_move_5d_pct=c.get('pre'),pre_move_z=c.get('z'),tweet_url=f"https://x.com/{h}/status/{c['tweet']['twitter_id']}" if c.get('tweet') else '',tweet_text=(c['tweet']['content'] if c.get('tweet') else '')))
summ=''.join(f"<tr><td><a href='#{h}'>@{h}</a></td><td class=n>{n}</td><td class=n>{ex}</td><td class=n>{f(m,2)}</td><td class=n>{s:.2f}</td><td class=n>{pf:.2f}</td><td class=n>{pfx:.2f}</td><td class=n>{pm}/{mo}</td><td class=n>{hi:.0%}</td></tr>" for h,n,W,m,hi,pf,pfx,pm,mo,s,ex in summary)
page=f"""<!doctype html><html><head><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><meta name=robots content="noindex,nofollow"><title>Validation: the 8 "right" accounts</title><style>
body{{margin:0;background:#16120e;color:#efe6d6;font:13px/1.45 -apple-system,Segoe UI,Helvetica,Arial,sans-serif;padding:20px 22px}}a{{color:#d2a157}}h1{{font:600 22px Georgia,serif;margin:0 0 6px}}h2{{font:600 18px Georgia,serif;margin:34px 0 8px;border-top:1px solid #d2a15733;padding-top:18px}}h3{{font-size:13px;color:#efe6d699;text-transform:uppercase;letter-spacing:.08em;margin:16px 0 6px}}
table{{border-collapse:collapse;font-size:12px}}td,th{{padding:3px 6px;border-bottom:1px solid #d2a1571a;text-align:left;vertical-align:top}}th{{color:#efe6d677;font-weight:500;white-space:nowrap}}.n{{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}}.pos{{color:#5fb88a}}.neg{{color:#d0705c}}.dim{{color:#efe6d666;font-size:12px}}
.scroll{{overflow-x:auto}}.tw{{color:#efe6d6aa}}.twc{{min-width:280px;max-width:460px}}.math{{background:#201a14;border:1px solid #d2a15733;border-radius:8px;padding:10px 12px;line-height:1.7;max-width:900px}}.grid{{display:flex;gap:16px;flex-wrap:wrap;align-items:flex-start}}
.flags{{background:#2a1f14;border-left:3px solid #d2a157;padding:6px 12px;margin:10px 0;max-width:1000px}}.flags ul{{margin:4px 0;padding-left:18px}}details{{margin:4px 0}}summary{{cursor:pointer;color:#efe6d6cc}}.box{{max-width:1000px;color:#efe6d6bb}}code{{color:#d2a157}}
</style></head><body><h1>Validation: the 8 "right" accounts</h1>
<div class=box><p><b>How it works.</b> Inputs are two DB tables. <code>source_call_outcomes</code> = closed calls (closed when the account flips stance, or when it goes stale after going quiet on a name). <code>source_positions</code> = current open calls, marked daily. The entry price is the close on the day of the call (not the open), so a call isn't credited for moves before the tweet. Return is signed by stance (bearish profits when the price falls). <b>Benchmark</b>: BTC for crypto, SPY for everything else, over the same dates and with the same sign. <b>Alpha</b> = return − benchmark return. A bearish call's benchmark is "short SPY/BTC", and calls on BTC/SPY themselves get ~0 alpha by construction.</p>
<p><b>Filters</b>: only calls held 30–180 days (closed: entry→exit; open: entry→today). Dropped: reactions (5-day pre-move z≥2 and ≥5%: chasing a move already underway), stablecoins, and calls the pipeline couldn't price. Each call's alpha is capped at ±{CAP}%. Closed calls weigh 1.0; open calls weigh 0.5 (not finished yet).</p>
<p><b>"Right" gate</b>: shrunk mean alpha &gt; 0, profit factor ≥ 1.5, profit factor without the single best call ≥ 1.1, and positive in at least half the entry months. Hit rate is shown but isn't a gate. Source tweets are auto-matched: the stored entry tweet for open calls, otherwise a tweet by the account within ±2 days of entry that mentions the ticker. Spot-check those.</p>
<p>Data as of Dec 10, 2026. CSV with every row: <a href="intel-validation-4c1e9a7d.csv">intel-validation-4c1e9a7d.csv</a></p></div>
<table><tr><th>Account</th><th>Counted</th><th>Excluded</th><th>Mean alpha</th><th>Score</th><th>PF</th><th>PF ex-best</th><th>Months +</th><th>Hit</th></tr>{summ}</table>
{''.join(sections)}</body></html>"""
pub='/home/ubuntu/.openclaw/workspace/repos/junto/public/'
open(pub+'intel-validation-4c1e9a7d.html','w').write(page)
with open(pub+'intel-validation-4c1e9a7d.csv','w',newline='') as fh:
    w=csv.DictWriter(fh,fieldnames=list(rows_csv[0].keys())); w.writeheader(); w.writerows(rows_csv)
for s in summary: print(s[0],'n',s[1],'excl',s[10],'mean %.2f pf %.2f pfx %.2f'%(s[3],s[5],s[6]))
