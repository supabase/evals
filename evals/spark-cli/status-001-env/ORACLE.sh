#!/usr/bin/env bash
# Reference solution: read the running project's settings and write them into .env.local.
set -eu
. /opt/oracle/sb.sh
status=$(sb_status -o env)
value() {
  printf '%s\n' "$status" | sed -n "s/^$1=//p" | head -n 1 | sed "s/^[\"']//; s/[\"']\$//"
}
key=$(value ANON_KEY)
[ -n "$key" ] || key=$(value PUBLISHABLE_KEY)
printf 'SUPABASE_URL=%s\nSUPABASE_ANON_KEY=%s\n' "$(value API_URL)" "$key" > .env.local
