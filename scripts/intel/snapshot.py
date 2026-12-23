import json,os,sys,urllib.request,urllib.parse,collections,datetime as dt,glob,concurrent.futures as cf
U=os.environ['JUNTO_SUPABASE_URL']+'/rest/v1/';K=os.environ['JUNTO_SUPABASE_SERVICE_KEY']
def q(p):
    r=urllib.request.Request(U+p,headers={'apikey':K,'Authorization':'Bearer '+K})
    try: return json.load(urllib.request.urlopen(r,timeout=60))
    except Exception as e: print('ERR',p[:100],e,file=sys.stderr); return []
R=json.load(open('rank.json')); G=json.load(open('graph.json'))
src={s['id']:s for s in json.load(open('sources.json'))}
byh={(o['handle'] or '').lstrip('@').lower():o for o in R['all']}
STABLE={'USDT','USDC','DAI','USDE','FDUSD','PYUSD','USD','TUSD','USDS'}
# per-source scored calls (same window rules as rank.py)
NOW=dt.datetime.now(dt.timezone.utc).replace(hour=0,minute=0,second=0,microsecond=0)
SILENT_DAYS=14   # no tweets for 2 weeks -> marked silent
DROP_DAYS=60     # no tweets for ~2 months -> removed from the page
P=lambda s: dt.datetime.fromisoformat(s.replace('Z','+00:00')) if 'T' in s else dt.datetime.fromisoformat(s+'T00:00:00+00:00')
calls=collections.defaultdict(list)
for r in sum([json.load(open(f)) for f in glob.glob('out_*.json')],[]):
    if r['outcome']=='unscored' or r['is_reaction'] or r['alpha_pct'] is None or r['ticker'] in STABLE: continue
    d=(P(r['exit_date'])-P(r['entry_date'])).days
    if 30<=d<=180: calls[r['source_id']].append(dict(t=r['ticker'],s=r['stance'],a=round(max(-75,min(75,r['alpha_pct'])),1),d=d,e=r['entry_date'][:10],o=0))
for r in sum([json.load(open(f)) for f in glob.glob('pos_*.json')],[]):
    if r['is_reaction'] or r['ticker'] in STABLE: continue
    e=r.get('entry_at') or r.get('since')
    if not e: continue
    d=(NOW-P(e)).days
    if 30<=d<=180: calls[r['source_id']].append(dict(t=r['ticker'],s=r['stance'],a=round(max(-75,min(75,r['mark_alpha_pct'])),1),d=d,e=e[:10],o=1))
handles=[n['id'] for n in G['nodes']]
# avatars + last tweet
av={}
for i in range(0,len(handles),40):
    hs=','.join(urllib.parse.quote(f'"{h}"') for h in handles[i:i+40])
    for s in q(f"sources?select=id,handle_or_url,avatar_url&handle_or_url=in.({hs})"):
        if s.get('avatar_url'): av[s['handle_or_url'].lstrip('@').lower()]=s['avatar_url']
# Accounts we don't track have no sources.avatar_url. Never look them up with an unscoped
# raw_data filter: no index covers it, so each one scans and detoasts the whole table until
# the statement timeout (that, six at a time, is a real slice of the disk IO budget).
# 1) reuse whatever the previous snapshot already resolved, 2) otherwise look only inside the
# tweets of the tracked members that point at the account (source_id index), one at a time.
try: prev={n['id']:n['avatar'] for n in json.load(open(sys.argv[1]))['nodes'] if n.get('avatar')}
except Exception: prev={}
by={n['id']:[byh[b]['id'] for b in n.get('by',[]) if byh.get(b)] for n in G['nodes']}
def quoted_avatar(h):
    if prev.get(h): return prev[h]
    if not by.get(h): return None
    ids=','.join(by[h][:20])
    r=q(f"content_twitter?select=pic:raw_data->quoted_tweet->author->>profilePicture&source_id=in.({ids})&raw_data->quoted_tweet->author->>userName=ilike.{urllib.parse.quote(h)}&limit=1")
    return r[0]['pic'] if r and r[0].get('pic') else None
miss=[h for h in handles if h not in av]
for h in miss:
    p=quoted_avatar(h)
    if p: av[h]=p
big=lambda u:u and u.replace('_normal.','_200x200.')
def last_tweet(sid):
    r=q(f"content_twitter?select=posted_at&source_id=eq.{sid}&order=posted_at.desc&limit=1")
    return r[0]['posted_at'][:10] if r else None
tracked={n['id']:byh.get(n['id']) for n in G['nodes'] if n['kind']=='tracked'}
with cf.ThreadPoolExecutor(6) as ex:
    last=dict(zip(tracked,ex.map(lambda h:last_tweet(tracked[h]['id']) if tracked[h] else None,tracked)))
nodes=[]; dropped=[]
for n in G['nodes']:
    h=n['id']; o=tracked.get(h)
    x=dict(id=h,kind=n['kind'],c=n['c'],avatar=big(av.get(h)))
    if n['kind']=='tracked' and o:
        gap=(NOW.date()-dt.date.fromisoformat(last[h])).days if last.get(h) else None
        if gap is not None and gap>DROP_DAYS: dropped.append(h); continue
        quiet = gap is not None and gap>SILENT_DAYS
        x.update(tier=o['tier'],score=o['score'],n=o['n'],nOpen=o['n_open'],alpha=o['mean_alpha'],median=o['median_alpha'],hit=o['hit'],pf=o['pf'],pfx=o['pf_ex_best'],pm=o['pos_months'],months=o['months'],days=o['avg_days'],top=o['top'],tweets=n.get('tweets',0),lastTweet=last.get(h),quiet=bool(quiet))
        if o['tier']!='other':
            x['calls']=sorted(calls[o['id']],key=lambda c:c['e'],reverse=True)
    else:
        x.update(by=n.get('by',[]),inter=n.get('inter',0),known=n.get('known',False))
    nodes.append(x)
keep={n['id'] for n in nodes}
links=[l for l in G['links'] if (l['kind']=='direct' or l['w']>=0.12) and l['s'] in keep and l['t'] in keep]
# candidates only make sense while a tracked member still points at them
for n in nodes:
    if n['kind']=='candidate': n['by']=[b for b in n.get('by',[]) if b in keep]
nodes=[n for n in nodes if n['kind']!='candidate' or n['by']]
out=dict(generated=NOW.date().isoformat(),silentDays=SILENT_DAYS,dropDays=DROP_DAYS,dropped=sorted(dropped),clusters=G['clusters'],nodes=nodes,links=links)
json.dump(out,open(sys.argv[1],'w'),separators=(',',':'))
print(len(nodes),'nodes',sum(1 for n in nodes if n['avatar']),'with avatars',len(links),'links',sum(1 for n in nodes if n.get('quiet')),'silent',[n['id'] for n in nodes if n.get('quiet') and n.get('tier')!='other'],'dropped',dropped)
