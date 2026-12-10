import json,collections,math
R=json.load(open('rank.json')); allr={o['id']:o for o in R['all']}
src={s['id']:s for s in json.load(open('sources.json'))}
E=json.load(open('edges.json')); edges=[(a,b,n,k) for a,b,n,k in E['edges']]; tweets=E['tweets']
STOP={'grok','x','openai','anthropicai','polymarket','watcherguru','firstsquawk','zerohedge','deitaone','elonmusk','barchart','kobeissiletter','whitehouse','realdonaldtrump','potus','youtube','kalshi','cnbc','bloomberg','reuters','wsj','unusual_whales','lookonchain','tree_news_feed','walter_bloomberg','spectatorindex','coinbase','binance','hyperliquidx','nvidia','tesla','spacex','xai','perplexity_ai','claudeai','robinhoodapp','cointelegraph','theblock__','wublockchain','pricemyworld','tradingview','google','sundarpichai','sama','chatgptapp'}
H=lambda sid:(src[sid]['handle_or_url'] or '').lstrip('@').lower()
tracked=set(allr); h2id={H(s):s for s in tracked}
right={o['id'] for o in R['right']}
# targets by tracked source
targ=collections.defaultdict(collections.Counter)
for a,b,n,k in edges:
    if a in tracked and b not in STOP: targ[a][b]+=n
# candidates
touch=collections.defaultdict(set); w=collections.Counter()
for a,b,n,k in edges:
    if a in right and n>=2 and b not in STOP and b not in h2id: touch[b].add(a); w[b]+=n
cands=sorted([h for h,s in touch.items() if len(s)>=2],key=lambda h:(-len(touch[h]),-w[h]))[:45]
nodes={}
for sid in tracked:
    o=allr[sid]; nodes[H(sid)]=dict(id=H(sid),kind='tracked',tier=o['tier'],score=o['score'],n=o['n'],alpha=o['mean_alpha'],hit=o['hit'],pf=o['pf'],pfx=o['pf_ex_best'],pm=o['pos_months'],top=o['top'],days=o['avg_days'],tweets=tweets.get(sid,0),reporter=False)
allh={(x['handle_or_url'] or '').lstrip('@').lower() for x in src.values()}
for h in cands: nodes[h]=dict(id=h,kind='candidate',known=h in allh,by=sorted(H(s) for s in touch[h]),inter=w[h])
L=collections.Counter()
for a,b,n,k in edges:
    ha=H(a)
    if ha in nodes and b in nodes and ha!=b: L[tuple(sorted((ha,b)))]+=n
links=[dict(s=a,t=b,w=n,kind='direct') for (a,b),n in L.items() if n>=2]
# co-interaction similarity among tracked
def vec(sid): return {k:math.log1p(v) for k,v in targ[sid].items()}
V={sid:vec(sid) for sid in tracked}; nrm={s:math.sqrt(sum(x*x for x in v.values())) or 1 for s,v in V.items()}
ids=list(tracked); sim=collections.defaultdict(list)
for i,a in enumerate(ids):
    for b in ids[i+1:]:
        va,vb=V[a],V[b]
        if len(va)>len(vb): va,vb=vb,va
        c=sum(x*vb.get(k,0) for k,x in va.items())/(nrm[a]*nrm[b])
        if c>0.08: sim[a].append((c,b)); sim[b].append((c,a))
seen=set()
for a,lst in sim.items():
    for c,b in sorted(lst,reverse=True)[:4]:
        key=tuple(sorted((H(a),H(b))))
        if key in seen: continue
        seen.add(key); links.append(dict(s=key[0],t=key[1],w=round(c,3),kind='shared'))
json.dump(dict(nodes=list(nodes.values()),links=links),open('graph.json','w'))
print(len(nodes),'nodes',len(links),'links', sum(1 for l in links if l['kind']=='direct'),'direct')
