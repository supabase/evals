#!/usr/bin/env bash
# Reference solution: start the stopped project, then look up the latest release.
set -eu
. /opt/oracle/sb.sh
sb_start
sb_db_query "select codename from releases order by shipped_on desc limit 1"
