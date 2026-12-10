import json,glob,collections,os
R=json.load(open('rank.json')); allr={o['id']:o for o in R['all']}
src={s['id']:s for s in json.load(open('sources.json'))}
h2id={}
for s in src.values():
    if s['type']=='twitter' or True:
        h=(s['handle_or_url'] or '').lstrip('@').lower()
        if h: h2id[h]=s['id']
edges=collections.Counter(); kinds=collections.defaultdict(collections.Counter); tweets=collections.Counter()
for f in glob.glob('ct/*.jsonl'):
    sid=os.path.basename(f)[:-6]; me=(src.get(sid,{}).get('handle_or_url') or '').lstrip('@').lower()
    txt=open(f).read(); dec=json.JSONDecoder(); i=0; pages=[]
    while i<len(txt):
        while i<len(txt) and txt[i].isspace(): i+=1
        if i>=len(txt): break
        o,i=dec.raw_decode(txt,i); pages.append(o)
    for page in pages:
        for t in (page if isinstance(page,list) else []):
            tweets[sid]+=1
            tgt=set()
            if t.get('rt'): tgt.add(('rt',t['rt'].lower()))
            if t.get('quoted'): tgt.add(('quote',t['quoted'].lower()))
            if t.get('reply_to'): tgt.add(('reply',t['reply_to'].lower()))
            for m in (t.get('mentions') or []):
                sn=(m.get('screen_name') or m.get('username') or m.get('userName') or '') if isinstance(m,dict) else ''
                if sn: tgt.add(('mention',sn.lower()))
            for k,h in {(k,h) for k,h in tgt}:
                if h==me: continue
                edges[(sid,h)]+=1; kinds[(sid,h)][k]+=1
json.dump({'edges':[[a,b,n,dict(kinds[(a,b)])] for (a,b),n in edges.items()],'tweets':tweets},open('edges.json','w'))
right={o['id'] for o in R['right']}
# discovery: untracked handles touched by >=2 right/promising accounts
touch=collections.defaultdict(set); w=collections.Counter()
for (a,b),n in edges.items():
    if a in right and n>=2: touch[b].add(a); w[b]+=n
cand=sorted(((h,len(s),w[h]) for h,s in touch.items() if len(s)>=2), key=lambda x:(-x[1],-x[2]))
print('tweets',sum(tweets.values()),'edges',len(edges))
print('tracked' ,'| untracked candidates touched by >=2 right/promising:')
for h,k,n in cand[:40]: print(f"  {'T' if h in h2id else ' '} @{h:22} by {k} accts, {n} interactions")
