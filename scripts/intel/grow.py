"""Weekly "grow smart money": track up to MAX_ADD untracked accounts that the right/promising
pods interact with regularly, and kick off a modest history pull for each.

Run from the intel work dir (needs rank.json + sources.json from this week's run).
  python3 grow.py            # dry run: print picks
  python3 grow.py --apply    # insert sources (is_tracked) + POST /api/admin/deep-pull
Writes grow-<date>.json with what it did.
"""
import json,os,sys,urllib.request,urllib.parse,collections,datetime as dt
U=os.environ['JUNTO_SUPABASE_URL']+'/rest/v1/';K=os.environ['JUNTO_SUPABASE_SERVICE_KEY']
SITE='https://www.myjunto.xyz'; CRON=os.environ.get('CRON_SECRET','')
APPLY='--apply' in sys.argv
MAX_ADD=10; WINDOW_DAYS=45; MIN_MEMBERS=2; MIN_INTER=5
BACKFILL_DAYS=60; BACKFILL_MAX=300
# News/wire/mega/brand accounts: interaction ≠ signal, and they're expensive to pull.
STOP={'grok','x','openai','anthropicai','polymarket','watcherguru','firstsquawk','zerohedge','deitaone','elonmusk','barchart','kobeissiletter','whitehouse','realdonaldtrump','potus','youtube','kalshi','cnbc','bloomberg','reuters','wsj','unusual_whales','lookonchain','tree_news_feed','walter_bloomberg','spectatorindex','coinbase','binance','hyperliquidx','nvidia','tesla','spacex','xai','perplexity_ai','claudeai','robinhoodapp','cointelegraph','theblock__','wublockchain','pricemyworld','tradingview','google','sundarpichai','sama','chatgptapp','myjunto_xyz','federalreserve','sec_news','cmegroup','nasdaq','nyse','ycombinator','a16z','saylor','vitalikbuterin','cz_binance','jpow','jensenhuang','tradexyz'}
# Vetoes we've learned (one handle per line) — add here instead of editing STOP.
if os.path.exists('grow-skip.txt'): STOP|={l.strip().lstrip('@').lower() for l in open('grow-skip.txt') if l.strip() and not l.startswith('#')}
H={'apikey':K,'Authorization':'Bearer '+K}
def q(p):
    return json.load(urllib.request.urlopen(urllib.request.Request(U+p,headers=H),timeout=90))
R=json.load(open('rank.json')); src=json.load(open('sources.json'))
known={(s['handle_or_url'] or '').lstrip('@').lower():s for s in src}
smart=[o for o in R['right']]  # right + promising
since=(dt.datetime.now(dt.timezone.utc)-dt.timedelta(days=WINDOW_DAYS)).date().isoformat()
touch=collections.defaultdict(set); inter=collections.Counter()
for o in smart:
    me=(o['handle'] or '').lstrip('@').lower(); off=0
    while True:
        rows=q(f"content_twitter?select=reply_to:raw_data->>inReplyToUsername,mentions:raw_data->entities->user_mentions,quoted:raw_data->quoted_tweet->author->>userName,rt:raw_data->retweeted_tweet->author->>userName&source_id=eq.{o['id']}&posted_at=gte.{since}&order=posted_at.desc&offset={off}&limit=500")
        for t in rows:
            tg=set()
            for k in ('rt','quoted','reply_to'):
                if t.get(k): tg.add(t[k].lower())
            for m in (t.get('mentions') or []):
                sn=(m.get('screen_name') or m.get('username') or m.get('userName') or '') if isinstance(m,dict) else ''
                if sn: tg.add(sn.lower())
            for h in tg:
                if h and h!=me: touch[h].add(me); inter[h]+=1
        if len(rows)<500: break
        off+=500
cands=[]
for h,by in touch.items():
    if h in STOP or len(by)<MIN_MEMBERS or inter[h]<MIN_INTER: continue
    s=known.get(h)
    if s and s.get('is_tracked'): continue          # already tracked
    if s and s.get('is_reporter'): continue          # flagged news/reporter
    cands.append(dict(handle=h,members=sorted(by),interactions=inter[h],existing_untracked=bool(s)))
# Brand-new handles first; previously-untracked sources may have been dropped on purpose, so they
# never auto-retrack — they're listed for a human to decide.
cands.sort(key=lambda c:(-len(c['members']),-c['interactions']))
picks=[c for c in cands if not c['existing_untracked']][:MAX_ADD]
held=[c for c in cands if c['existing_untracked']][:10]
done=[]
for c in picks:
    if not APPLY: continue
    req=urllib.request.Request(U+'sources',data=json.dumps(dict(handle_or_url=c['handle'],type='twitter',is_active=True,is_tracked=True)).encode(),
        headers={**H,'Content-Type':'application/json','Prefer':'return=representation'},method='POST')
    try: sid=json.load(urllib.request.urlopen(req,timeout=60))[0]['id']
    except Exception as e: c['error']=f'insert: {e}'; continue
    c['source_id']=sid
    try:
        r=urllib.request.Request(f"{SITE}/api/admin/deep-pull?handle={urllib.parse.quote(c['handle'])}&days={BACKFILL_DAYS}&max={BACKFILL_MAX}",
            headers={'Authorization':'Bearer '+CRON,'User-Agent':'junto-intel-weekly'},method='POST',data=b'')
        c['backfill']=json.load(urllib.request.urlopen(r,timeout=90)).get('runId')
    except Exception as e: c['error']=f'backfill: {e}'
    done.append(c)
out=dict(date=dt.date.today().isoformat(),apply=APPLY,window_days=WINDOW_DAYS,picks=picks,held_previously_untracked=held)
json.dump(out,open(f"grow-{out['date']}.json",'w'),indent=1)
print(('ADDED ' if APPLY else 'WOULD ADD ')+', '.join(f"@{c['handle']}({len(c['members'])}/{c['interactions']})" for c in picks) or 'none')
if held: print('held (previously untracked): '+', '.join('@'+c['handle'] for c in held))
errs=[c for c in picks if c.get('error')]
if errs: print('errors: '+'; '.join(f"@{c['handle']} {c['error']}" for c in errs))
