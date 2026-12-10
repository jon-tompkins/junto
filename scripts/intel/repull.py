import json,os,urllib.request
U=os.environ['JUNTO_SUPABASE_URL']+'/rest/v1/';K=os.environ['JUNTO_SUPABASE_SERVICE_KEY']
def q(p):
    r=urllib.request.Request(U+p,headers={'apikey':K,'Authorization':'Bearer '+K})
    return json.load(urllib.request.urlopen(r,timeout=120))
for tbl,sel,pre in [('source_call_outcomes','source_id,ticker,stance,outcome,is_reaction,alpha_pct,entry_date,exit_date','out'),('source_positions','source_id,ticker,stance,since,entry_at,mark_return_pct,mark_alpha_pct,is_reaction','pos')]:
    o=0
    while True:
        d=q(f"{tbl}?select={sel}&order={'source_id,ticker' if pre=='pos' else 'id'}&offset={o}&limit=1000")
        if not d: break
        if pre=='pos': d=[x for x in d if x['mark_alpha_pct'] is not None]
        json.dump(d,open(f'{pre}_{o:05d}.json','w')); print(pre,o,len(d)); o+=1000
