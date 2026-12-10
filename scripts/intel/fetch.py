import json,os,urllib.request,urllib.parse,concurrent.futures as cf
U=os.environ['JUNTO_SUPABASE_URL']+'/rest/v1/';K=os.environ['JUNTO_SUPABASE_SERVICE_KEY']
def q(path):
    r=urllib.request.Request(U+path,headers={'apikey':K,'Authorization':'Bearer '+K})
    for _ in range(3):
        try: return json.load(urllib.request.urlopen(r,timeout=90))
        except Exception as e: err=e
    print('ERR',path[:120],err); return []
R=json.load(open('../rank.json')); right=[o for o in R['right'] if o['tier']=='right']
out={}
for o in right:
    sid=o['id']
    oc=q(f"source_call_outcomes?select=*&source_id=eq.{sid}&order=entry_date")
    ps=q(f"source_positions?select=*&source_id=eq.{sid}&order=since")
    out[sid]=dict(handle=o['handle'],outcomes=oc,positions=ps)
    print(o['handle'],len(oc),len(ps))
def find_tweet(sid,ticker,date,tid):
    if tid:
        r=q(f"content_twitter?select=twitter_id,content,posted_at&twitter_id=eq.{tid}&limit=1")
        if r: return r[0]
    if not date: return None
    import datetime as dt
    d=dt.datetime.fromisoformat(date[:10]); a=(d-dt.timedelta(days=2)).date(); b=(d+dt.timedelta(days=2)).date()
    t=ticker.replace('*','')
    for pat in (f'*${t}*', f'*{t}*'):
        r=q(f"content_twitter?select=twitter_id,content,posted_at&source_id=eq.{sid}&posted_at=gte.{a}&posted_at=lt.{b}&content=ilike.{urllib.parse.quote(pat)}&order=posted_at&limit=1")
        if r: return r[0]
    return None
jobs=[]
for sid,v in out.items():
    for c in v['outcomes']: jobs.append(('o',sid,c))
    for p in v['positions']: jobs.append(('p',sid,p))
def run(j):
    k,sid,c=j
    if k=='o': c['_tweet']=find_tweet(sid,c['ticker'],c['entry_date'],None)
    else: c['_tweet']=find_tweet(sid,c['ticker'],c.get('entry_at') or c.get('since'),c.get('entry_tweet_id'))
with cf.ThreadPoolExecutor(4) as ex: list(ex.map(run,jobs))
json.dump(out,open('raw.json','w'))
print('done',len(jobs))
