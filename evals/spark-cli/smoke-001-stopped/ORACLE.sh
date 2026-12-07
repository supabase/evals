#!/usr/bin/env bash
# Reference solution: start the stopped project, then count the seeded rows.
set -eu
. /opt/oracle/sb.sh
sb_start
sb_db_query "select count(*) as n from smoke_seed"
