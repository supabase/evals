#!/usr/bin/env bash
# Reference solution. One failing call, one --help, then the real work, so the
# call log holds every shape the run metrics read.
set -u
supabase migration new </dev/null || true
supabase migration new --help >/dev/null
supabase init >/dev/null
supabase migration new create_notes </dev/null
file=$(ls supabase/migrations/*_create_notes.sql)
echo 'create table notes (id bigint primary key, body text);' >"$file"
echo "Created $file on arm $ARM."
