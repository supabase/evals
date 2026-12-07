#!/usr/bin/env bash
# Reference solution: one query, in the arm's own form.
set -eu
. /opt/oracle/sb.sh
sb_db_query "select 1 as one"
