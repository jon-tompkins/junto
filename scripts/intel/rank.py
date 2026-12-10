import json,glob,collections,statistics as st,datetime as dt
STABLE={'USDT','USDC','DAI','USDE','FDUSD','PYUSD','USD','TUSD','USDS'}
CAP=75
NOW=dt.datetime.now(dt.timezone.utc).replace(hour=0,minute=0,second=0,microsecond=0)
P=lambda s: dt.datetime.fromisoformat(s.replace('Z','+00:00')) if 'T' in s else dt.datetime.fromisoformat(s+'T00:00:00+00:00')
src={s['id']:s for s in json.load(open('sources.json'))}
calls=collections.defaultdict(list)
for r in sum([json.load(open(f)) for f in glob.glob('out_*.json')],[]):
    if r['outcome']=='unscored' or r['is_reaction'] or r['alpha_pct'] is None or r['ticker'] in STABLE: continue
    r['alpha_pct']=max(-CAP,min(CAP,r['alpha_pct']))
    d=(P(r['exit_date'])-P(r['entry_date'])).days
    if 30<=d<=180: calls[r['source_id']].append(dict(t=r['ticker'],s=r['stance'],a=r['alpha_pct'],d=d,m=r['entry_date'][:7],open=False,w=1.0))
for r in sum([json.load(open(f)) for f in glob.glob('pos_*.json')],[]):
    if r['is_reaction'] or r['ticker'] in STABLE: continue
    r['mark_alpha_pct']=max(-CAP,min(CAP,r['mark_alpha_pct']))
    e=r.get('entry_at') or r.get('since')
    if not e: continue
    d=(NOW-P(e)).days
    if 30<=d<=180: calls[r['source_id']].append(dict(t=r['ticker'],s=r['stance'],a=r['mark_alpha_pct'],d=d,m=e[:7],open=True,w=0.5))
out=[]
for sid,cs in calls.items():
    s=src.get(sid,{})
    if s.get('is_reporter') or len(cs)<6: continue
    W=sum(c['w'] for c in cs); mean=sum(c['a']*c['w'] for c in cs)/W
    gains=sum(c['a']*c['w'] for c in cs if c['a']>0); losses=-sum(c['a']*c['w'] for c in cs if c['a']<0)
    best=max(c['a'] for c in cs)
    pf=gains/losses if losses else 99; pfx=(gains-best*max(c['w'] for c in cs if c['a']==best))/losses if losses else 99
    months=collections.defaultdict(float)
    for c in cs: months[c['m']]+=c['a']*c['w']
    pm=sum(1 for v in months.values() if v>0)/len(months)
    hit=sum(c['w'] for c in cs if c['a']>0)/W
    score=mean*len(cs)/(len(cs)+8)  # shrink small samples
    out.append(dict(id=sid,handle=s.get('handle_or_url'),type=s.get('type'),n=len(cs),n_open=sum(c['open'] for c in cs),mean_alpha=round(mean,2),median_alpha=round(st.median(c['a'] for c in cs),2),hit=round(hit,2),pf=round(pf,2),pf_ex_best=round(pfx,2),pos_months=round(pm,2),months=len(months),avg_days=round(st.mean(c['d'] for c in cs)),score=round(score,2),
      top=sorted({c['t'] for c in cs}, key=lambda t:-sum(1 for c in cs if c['t']==t))[:6]))
out.sort(key=lambda x:-x['score'])
for o in out:
    o['tier']='right' if (o['score']>0 and o['pf']>=1.5 and o['pf_ex_best']>=1.1 and o['pos_months']>=0.5) else 'promising' if (o['score']>0 and o['pf']>=1.2) else 'other'
right=[o for o in out if o['tier']!='other']
json.dump(dict(all=out,right=right),open('rank.json','w'),indent=1)
print(len(calls),'sources w/ 1-6mo calls;',len(out),'eligible;',len(right),'pass')
for o in right[:30]: print(f"{o['tier'][:4]} {o['handle']:22} n={o['n']:3}({o['n_open']}o) alpha={o['mean_alpha']:6} med={o['median_alpha']:6} hit={o['hit']} pf={o['pf']} pfx={o['pf_ex_best']} pm={o['pos_months']}/{o['months']} {o['top']}")
