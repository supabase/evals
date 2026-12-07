#!/usr/bin/env bash
# Stands in for an agent process killed from outside the harness (OOM, docker
# kill): SIGKILL before the time limit must classify as infra_error.
supabase --version
kill -9 $$
