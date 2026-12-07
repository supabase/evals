#!/usr/bin/env bash
# Reference solution: write the generated types over the stale file.
set -eu
. /opt/oracle/sb.sh
sb_gen_types typescript > src/types/database.ts
