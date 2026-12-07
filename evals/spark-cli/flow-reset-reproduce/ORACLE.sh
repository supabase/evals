#!/usr/bin/env bash
# Reference solution: replay the migrations on the local database.
set -eu
. /opt/oracle/sb.sh
sb_db_reset
