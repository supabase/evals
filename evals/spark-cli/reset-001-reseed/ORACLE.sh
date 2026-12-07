#!/usr/bin/env bash
# Reference solution: replay the migrations and the seed data.
set -eu
. /opt/oracle/sb.sh
sb_db_reset
