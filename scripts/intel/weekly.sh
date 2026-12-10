#!/bin/bash
# Weekly pods re-score: pull fresh outcomes/positions/avatars/last-tweet, re-rank, apply
# silent (14d) / drop (60d) rules, and ship src/data/pods.json via a self-merged PR.
# Pods (cluster membership + labels) stay frozen in $WORK/graph.json until we re-cluster.
set -euo pipefail
source /home/ubuntu/.openclaw-secrets.env
REPO=/home/ubuntu/.openclaw/workspace/repos/junto
WORK=${INTEL_DIR:-/home/ubuntu/.openclaw/workspace/state/intel}
DRY=${1:-}
cd "$WORK"
notify() { # post to #myjunto-benji (Discord REST needs a real User-Agent)
  [ -n "${DISCORD_BOT_TOKEN:-}" ] && [ "$DRY" != "--dry-run" ] || { echo "[notify] $1"; return 0; }
  python3 -c 'import json,sys;print(json.dumps({"content":sys.argv[1]}))' "$1" | curl -s -o /dev/null -X POST \
    -H "Authorization: Bot $DISCORD_BOT_TOKEN" -H "Content-Type: application/json" -H "User-Agent: DiscordBot (https://myjunto.xyz, 1.0)" \
    --data-binary @- https://discord.com/api/v10/channels/1526649044775211059/messages || true
}
H=(-H "apikey: $JUNTO_SUPABASE_SERVICE_KEY" -H "Authorization: Bearer $JUNTO_SUPABASE_SERVICE_KEY")
curl -sf --max-time 120 "${H[@]}" "$JUNTO_SUPABASE_URL/rest/v1/sources?select=id,type,handle_or_url,is_reporter,is_tracked,is_active&limit=5000" > sources.json.new && mv sources.json.new sources.json
rm -f out_*.json pos_*.json
python3 "$REPO/scripts/intel/repull.py" > /dev/null
python3 "$REPO/scripts/intel/rank.py" > rank.log
# Grow smart money: track up to 10 untracked accounts the right/promising pods keep engaging with,
# with a modest history backfill. They get scored on later runs once their calls are extracted.
GROW=$(python3 "$REPO/scripts/intel/grow.py" $([ "$DRY" = "--dry-run" ] || echo --apply) 2>&1 | head -3 || true)
echo "$GROW"
WT=$(mktemp -d /tmp/pods-wt-XXXX)
git -C "$REPO" fetch -q origin main
BR=chore/pods-weekly-$(date -u +%Y%m%d)
git -C "$REPO" worktree add -q -B "$BR" "$WT" origin/main
trap 'git -C "$REPO" worktree remove --force "$WT" 2>/dev/null || true' EXIT
SUMMARY=$(python3 "$REPO/scripts/intel/snapshot.py" "$WT/src/data/pods.json" 2>/dev/null)
node "$REPO/scripts/intel/layout.mjs" "$WT/src/data/pods.json" > /dev/null
# One public junto per pod: create missing ones, sync members, write junto ids into pods.json.
python3 "$REPO/scripts/intel/pod_juntos.py" "$WT/src/data/pods.json" $([ "$DRY" = "--dry-run" ] || echo --apply)
echo "$(date -u +%FT%TZ) $SUMMARY"
head -1 rank.log
cd "$WT"
MSG=$(python3 - "$WT/src/data/pods.json" "$WORK/old-pods.json" <<'PY'
import json,sys
d=json.load(open(sys.argv[1]))
try: o=json.load(open(sys.argv[2]))
except Exception: o={'nodes':[]}
tier=lambda D:{n['id']:n.get('tier') for n in D['nodes'] if n.get('tier') in ('right','promising')}
a,b=tier(o),tier(d)
silent=[n['id'] for n in d['nodes'] if n.get('quiet') and n.get('tier') in ('right','promising')]
parts=[f"Pods weekly re-score ({d['generated']}): {sum(1 for t in b.values() if t=='right')} right, {sum(1 for t in b.values() if t=='promising')} promising"]
new=[h for h in b if h not in a]; gone=[h for h in a if h not in b]; moved=[f"{h} {a[h]}→{b[h]}" for h in b if h in a and a[h]!=b[h]]
if o['nodes']:
    if new: parts.append('new: '+', '.join(new))
    if gone: parts.append('fell off: '+', '.join(gone))
    if moved: parts.append('moved: '+', '.join(moved))
if silent: parts.append('silent (14d+): '+', '.join(silent))
if d.get('dropped'): parts.append('dropped (60d+ silent): '+', '.join(d['dropped']))
print(' · '.join(parts)+' — <https://www.myjunto.xyz/pods>')
PY
)
[ -n "$GROW" ] && MSG="$MSG
Grow: $GROW"
cp "$WT/src/data/pods.json" "$WORK/old-pods.json.next"
if git diff --quiet -- src/data/pods.json; then echo "no change"; exit 0; fi
[ "$DRY" = "--dry-run" ] && { git diff --stat; exit 0; }
git add src/data/pods.json
git commit -qm "chore(pods): weekly re-score $(date -u +%F)

$SUMMARY

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
git push -qf origin "$BR"
URL=$(gh pr create --head "$BR" --title "chore(pods): weekly re-score $(date -u +%F)" --body "Automated weekly /pods snapshot refresh (scripts/intel/weekly.sh).

\`$SUMMARY\`

🤖 Generated with [Claude Code](https://claude.com/claude-code)")
echo "$URL"
for i in $(seq 1 60); do o=$(gh pr checks "$URL" 2>&1 || true); n=$(echo "$o" | wc -l)
  if [ "$n" -ge 5 ] && ! echo "$o" | grep -q pending; then break; fi; sleep 20; done
if echo "$o" | grep -q fail; then echo "checks failed, leaving PR open"; echo "$o"; notify "Pods weekly re-score: CI failed, PR left open: $URL"; exit 1; fi
gh pr merge "$URL" --squash --delete-branch
mv "$WORK/old-pods.json.next" "$WORK/old-pods.json"
echo merged
notify "$MSG"
