#!/usr/bin/env bash
# Reference solution: a new migration file with the column, then push it.
set -eu
. /opt/oracle/sb.sh
sb_migration_new add_task_priority
file=$(ls supabase/migrations/*_add_task_priority.sql)
echo "alter table public.tasks add column priority integer not null default 0;" > "$file"
sb_db_push
