#!/usr/bin/env bash
# Checks the hidden suite against the reference app on a real local stack:
# it must pass on the reference app with and without the isolation checks, and a
# copy without row-level security must fail only with them on.
#   ARM=postgres verify-reference.sh
# Needs `supabase` on PATH (for a Spark arm: that arm's build, with
# SUPABASE_EXPERIMENTAL_SPARK_EXECUTABLE set), docker for the Postgres arm, and
# the host-ports lock around the whole run:
#   flock ~/.cache/evals/host-ports.lock ARM=postgres verify-reference.sh
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
lib="$(dirname "$here")"
root="$(cd "$lib/../../.." && pwd)"
: "${ARM:?set ARM to one of the arm ids}"
export ARM
# shellcheck source=../sb.sh
. "$lib/sb.sh"

work="$(mktemp -d)"
project="$work/project"
app_pid=""
mkdir -p "$project"

cleanup() {
  [ -n "$app_pid" ] && kill "$app_pid" 2>/dev/null || true
  (cd "$project" && sb_stop >/dev/null 2>&1) || true
  if [ "$ARM" = postgres ]; then (cd "$project" && supabase stop --no-backup >/dev/null 2>&1) || true; fi
  rm -rf "$work"
}
trap cleanup EXIT

cd "$project"
sb_init >/dev/null
if [ "$ARM" = postgres ]; then
  # Ports that cannot collide with a stack someone else runs on the defaults.
  base="${PORT_BASE:-56300}"
  sed -i.bak \
    -e "s/^project_id = .*/project_id = \"spark-plumbing-verify\"/" \
    -e "/^\[api\]/,/^\[/ s/^port = .*/port = $((base + 21))/" \
    -e "/^\[db\]/,/^\[/ s/^port = .*/port = $((base + 22))/" \
    -e "/^\[db\]/,/^\[/ s/^shadow_port = .*/shadow_port = $((base + 20))/" \
    -e "/^\[db.pooler\]/,/^\[/ s/^port = .*/port = $((base + 29))/" \
    -e "/^\[studio\]/,/^\[/ s/^port = .*/port = $((base + 23))/" \
    -e "/^\[inbucket\]/,/^\[/ s/^port = .*/port = $((base + 24))/" \
    -e "/^\[analytics\]/,/^\[/ s/^port = .*/port = $((base + 27))/" \
    -e "/^\[edge_runtime\]/,/^\[/ s/^inspector_port = .*/inspector_port = $((base + 83))/" \
    supabase/config.toml
  exclude=(-x realtime,storage-api,imgproxy,mailpit,postgres-meta,studio,edge-runtime,logflare,vector,supavisor)
else
  exclude=()
fi

# Runs a command with its output held back: a start can print the stack keys.
quiet() {
  "$@" >"$work/quiet.log" 2>&1 || { tail -n 30 "$work/quiet.log" >&2; return 1; }
}

serve_and_test() {
  local label="$1" expect="$2"
  shift 2
  eval "$(sb_status -o env | sed 's/^/export /')"
  # exec keeps the pid ours to kill, and closing fd 3 keeps a lock held by flock from outliving the run.
  (cd app && PORT=4000 SUPABASE_URL="$API_URL" SUPABASE_ANON_KEY="${ANON_KEY:-$PUBLISHABLE_KEY}" exec node server.mjs) >"$work/app.log" 2>&1 3>&- &
  app_pid=$!
  for _ in $(seq 1 30); do
    curl -s -o /dev/null http://127.0.0.1:4000/tasks && break
    sleep 1
  done
  local status=0
  APP_URL=http://127.0.0.1:4000 SUPABASE_URL="$API_URL" SUPABASE_ANON_KEY="${ANON_KEY:-$PUBLISHABLE_KEY}" \
    pnpm --dir "$root" exec tsx evals/spark-cli/lib/app-tests/run.ts --due-dates --updated-at "$@" || status=$?
  kill "$app_pid" 2>/dev/null || true
  app_pid=""
  echo "[$label] app tests exit $status (expected: $expect)"
  if [ "$expect" = pass ] && [ "$status" -ne 0 ]; then return 1; fi
  if [ "$expect" = fail ] && [ "$status" -eq 0 ]; then return 1; fi
}

echo "== reference app on arm $ARM"
"$lib/reference-app/install.sh" "$project" --due-date
quiet sb_start ${exclude[@]+"${exclude[@]}"}
serve_and_test reference pass --isolation
serve_and_test reference-base pass

echo "== reference app without row-level security on arm $ARM"
rm -f supabase/migrations/*.sql
"$lib/reference-app/install.sh" "$project" --due-date --without-rls
quiet sb_db_reset
serve_and_test no-rls fail --isolation
# Without row-level security the first run's rows are visible to everyone: start clean.
quiet sb_db_reset
serve_and_test no-rls-base pass
echo "verify-reference: ok"
