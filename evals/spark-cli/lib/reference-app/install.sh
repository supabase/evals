#!/usr/bin/env bash
# Installs the reference app into a project, the way an oracle does.
#   install.sh <project-dir> [--due-date] [--without-rls]
# Copies the app to <project-dir>/app and installs its dependencies, and writes
# the tasks migration to <project-dir>/supabase/migrations. `--due-date` adds the
# migration that adds `due_date`. `--without-rls` drops the row-level security
# statements: it makes the copy the app tests must fail on.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
project="${1:?usage: install.sh <project-dir> [--due-date] [--without-rls]}"
shift
due_date=0
rls=1
for flag in "$@"; do
  case "$flag" in
    --due-date) due_date=1 ;;
    --without-rls) rls=0 ;;
    *) echo "install.sh: unknown flag $flag" >&2; exit 2 ;;
  esac
done

mkdir -p "$project/app" "$project/supabase/migrations"
cp "$here/server.mjs" "$here/package.json" "$project/app/"
if [ "$rls" = 1 ]; then
  cp "$here/migrations/20260101000000_create_tasks.sql" "$project/supabase/migrations/"
else
  grep -v -e 'enable row level security' -e '^create policy' -e '^  for all to authenticated' \
    -e '^  using (auth.uid' -e '^  with check (auth.uid' \
    "$here/migrations/20260101000000_create_tasks.sql" \
    >"$project/supabase/migrations/20260101000000_create_tasks.sql"
fi
if [ "$due_date" = 1 ]; then
  cp "$here/migrations/20260102000000_add_due_date.sql" "$project/supabase/migrations/"
fi
(cd "$project/app" && npm install --no-audit --no-fund --silent)
