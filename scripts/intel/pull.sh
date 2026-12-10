#!/bin/bash
H=(-H "apikey: $JUNTO_SUPABASE_SERVICE_KEY" -H "Authorization: Bearer $JUNTO_SUPABASE_SERVICE_KEY"); U=$JUNTO_SUPABASE_URL/rest/v1
sid=$1; mkdir -p ct; o=0; : > ct/$sid.jsonl
while :; do
  r=$(curl -s --max-time 60 "${H[@]}" "$U/content_twitter?select=posted_at,is_retweet,is_reply,reply_to:raw_data->>inReplyToUsername,mentions:raw_data->entities->user_mentions,quoted:raw_data->quoted_tweet->author->>userName,rt:raw_data->retweeted_tweet->author->>userName&source_id=eq.$sid&posted_at=gte.2026-06-10&order=posted_at.desc&offset=$o&limit=300")
  n=$(echo "$r" | python3 -c "import json,sys;d=json.load(sys.stdin);print(len(d) if isinstance(d,list) else -1)")
  [ "$n" -le 0 ] && { [ "$n" = -1 ] && echo "ERR $sid $r" | head -c 300; break; }
  echo "$r" >> ct/$sid.jsonl; o=$((o+300)); [ "$n" -lt 300 ] && break
done
