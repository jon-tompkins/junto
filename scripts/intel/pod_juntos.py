"""One public junto per pod, membership synced weekly, junto ids written into pods.json.

  python3 pod_juntos.py <pods.json>           # dry run: show adds/removes, still annotate ids we already have
  python3 pod_juntos.py <pods.json> --apply   # create missing juntos + sync junto_sources + ensure dispatches
  python3 pod_juntos.py --dispatches-only     # just ensure every mapped pod has its daily dispatch
Mapping pod label -> junto id lives in $WORK/pod-juntos.json (labels are hand-set and frozen).
Each pod junto gets one public daily dispatch (newsletters_v2, weekday mornings, history-aware),
held by an admin-account subscription because generation needs an active subscriber (same setup
as the sector smart-money dispatches). Each dispatch is one LLM synthesis a weekday on the myjunto key.
"""
import json,os,sys,urllib.request,datetime as dt
U=os.environ['JUNTO_SUPABASE_URL']+'/rest/v1/';K=os.environ['JUNTO_SUPABASE_SERVICE_KEY']
OWNER='8a456f2a-113c-4243-8714-e35c190a1d82'  # same owner as the sector smart-money juntos
SKIP={'Mixed'}  # catch-all cluster, not a real pod
MIN_MEMBERS=3
APPLY='--apply' in sys.argv
DISPATCH_ONLY='--dispatches-only' in sys.argv
PODS=None if DISPATCH_ONLY else sys.argv[1]; MAP='pod-juntos.json'
H={'apikey':K,'Authorization':'Bearer '+K,'Content-Type':'application/json'}
def req(method,p,body=None,prefer=None):
    h=dict(H)
    if prefer: h['Prefer']=prefer
    r=urllib.request.Request(U+p,method=method,headers=h,data=json.dumps(body).encode() if body is not None else None)
    with urllib.request.urlopen(r,timeout=60) as f:
        t=f.read(); return json.loads(t) if t else None
TEMPLATE='8d255f4c-e266-4bc5-9f64-13d79fa257f1'  # "Investment Brief", same as the sector dispatches
DAYS=['mon','tue','wed','thu','fri']
def pod_prompt(label):
    return (f"SCOPE: the {label} pod, a cluster of tracked accounts that reply to, quote and mention each other. "
        "Write it as the read on this conversation: where the pod agrees (consensus forming), where members disagree, "
        "and what changed since the last dispatch (new calls, flips, exits). Weight members with the best measured track "
        "records more heavily and name them. Lead with the highest-conviction, actionable calls (ticker, direction, why). "
        f"Skip topics outside {label.lower()} unless several members are clearly rotating into them.")
def ensure_dispatch(jid,label):
    """One daily dispatch per pod junto. Idempotent: keyed on junto_id."""
    have=req('GET',f'newsletters_v2?select=id&junto_id=eq.{jid}')
    if have: return None
    nl=req('POST','newsletters_v2',{'name':f'{label} Pod','description':
        f"Daily read from the {label.lower()} pod: what this cluster of accounts agrees on, argues about, and changed today. "
        "Weighted to the members with the best track records. See myjunto.xyz/pods.",
        'prompt':'','secondary_prompt':pod_prompt(label),'admin_user_id':OWNER,'is_public':True,
        'schedule_cadence':'daily','credit_cost':1,'default_send_windows':['morning'],'send_days':DAYS,
        'prompt_template_id':TEMPLATE,'keywords':[],'junto_id':jid,'is_personal':False,
        'audio_enabled':False,'history_aware':True},prefer='return=representation')[0]
    req('POST','subscriptions',{'user_id':OWNER,'newsletter_id':nl['id'],'is_active':True,'schedule_cadence':'daily',
        'send_windows':['morning'],'receive_days':DAYS,'receive_windows':['morning'],'delivery_channel':'email','audio_enabled':False})
    return nl['id']
m=json.load(open(MAP)) if os.path.exists(MAP) else {}
if DISPATCH_ONLY:
    for label,jid in m.items():
        nid=ensure_dispatch(jid,label)
        print(f"{label}: {'created dispatch '+nid if nid else 'dispatch exists'}")
    sys.exit(0)
d=json.load(open(PODS))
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
        nid=ensure_dispatch(jid,label)
        if nid: log.append(f"{label}: created dispatch {nid}")
    log.append(f"{label}: +{len(add)} -{len(rm)} ({len(want)} members)")
    out[cid]=jid
if APPLY: json.dump(m,open(MAP,'w'),indent=1)
d['juntos']=out
json.dump(d,open(PODS,'w'),separators=(',',':'))
print('\n'.join(log))
