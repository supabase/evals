#!/usr/bin/env bash
# Reference solution: diff the schema files against the database into a migration file.
set -eu
. /opt/oracle/sb.sh
sb_db_diff -f add_labels
