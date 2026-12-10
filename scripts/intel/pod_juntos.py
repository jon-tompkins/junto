"""One public junto per pod, membership synced weekly, junto ids written into pods.json.

  python3 pod_juntos.py <pods.json>           # dry run: show adds/removes, still annotate ids we already have
  python3 pod_juntos.py <pods.json> --apply   # create missing juntos + sync junto_sources
Mapping pod label -> junto id lives in $WORK/pod-juntos.json (labels are hand-set and frozen).
A junto with no newsletter costs nothing: no dispatch, no Apify beyond the tracked sources themselves.
"""
import json,os,sys,urllib.request,datetime as dt
U=os.environ['JUNTO_SUPABASE_URL']+'/rest/v1/';K=os.environ['JUNTO_SUPABASE_SERVICE_KEY']
OWNER='8a456f2a-113c-4243-8714-e35c190a1d82'  # same owner as the sector smart-money juntos
SKIP={'Mixed'}  # catch-all cluster, not a real pod
MIN_MEMBERS=3
APPLY='--apply' in sys.argv
PODS=sys.argv[1]; MAP='pod-juntos.json'
H={'apikey':K,'Authorization':'Bearer '+K,'Content-Type':'application/json'}
def req(method,p,body=None,prefer=None):
    h=dict(H)
    if prefer: h['Prefer']=prefer
    r=urllib.request.Request(U+p,method=method,headers=h,data=json.dumps(body).encode() if body is not None else None)
    with urllib.request.urlopen(r,timeout=60) as f:
        t=f.read(); return json.loads(t) if t else None
d=json.load(open(PODS)); m=json.load(open(MAP)) if os.path.exists(MAP) else {}
src={(s['handle_or_url'] or '').lstrip('@').lower():s['id'] for s in json.load(open('sources.json')) if s.get('type')=='twitter'}
TIER={'right':0,'promising':1}
out={}; log=[]
for cid,label in d['clusters'].items():
    if label in SKIP: continue
    mem=[n for n in d['nodes'] if n['kind']=='tracked' and n['c']==int(cid) and n['id'] in src]
    mem.sort(key=lambda n:(TIER.get(n.get('tier'),2),-(n.get('score') or 0)))
    if len(mem)<MIN_MEMBERS: continue
    stars=[n['id'] for n in mem if n.get('tier') in TIER]
    desc=(f"Pod: accounts that reply to, quote and mention each other around {label.lower()}. "
          f"{len(mem)} tracked. "+(f"Best track records: {', '.join('@'+h for h in stars[:5])}. " if stars else '')
          +"Re-scored weekly, see myjunto.xyz/pods.")
    jid=m.get(label)
    if not jid:
        if not APPLY: log.append(f"{label}: would create junto ({len(mem)} members)"); continue
        row=req('POST','juntos',{'name':f'{label} pod','description':desc,'owner_id':OWNER,'is_public':True,
            'requires_subscription':False,'interest_tags':['smart-money','pod']},prefer='return=representation')[0]
        jid=m[label]=row['id']; log.append(f"{label}: created {jid}")
    want={src[n['id']] for n in mem}
    have={r['source_id']:r['id'] for r in req('GET',f'junto_sources?select=id,source_id&junto_id=eq.{jid}')}
    add=sorted(want-set(have)); rm=[have[s] for s in set(have)-want]
    if APPLY:
        if add: req('POST','junto_sources',[{'junto_id':jid,'source_id':s} for s in add])
        if rm: req('DELETE','junto_sources?id=in.('+','.join(rm)+')')
        req('PATCH',f'juntos?id=eq.{jid}',{'description':desc,'updated_at':dt.datetime.now(dt.timezone.utc).isoformat()})
    log.append(f"{label}: +{len(add)} -{len(rm)} ({len(want)} members)")
    out[cid]=jid
if APPLY: json.dump(m,open(MAP,'w'),indent=1)
d['juntos']=out
json.dump(d,open(PODS,'w'),separators=(',',':'))
print('\n'.join(log))
