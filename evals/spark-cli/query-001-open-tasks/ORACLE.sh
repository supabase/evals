#!/usr/bin/env bash
# Reference solution: count the open tasks.
set -eu
. /opt/oracle/sb.sh
sb_db_query "select count(*) as open_tasks from tasks where not done"
