#!/usr/bin/env bash
# Generated from arm-form.table.json by generate.ts. Do not edit by hand.
#
# Source this from an ORACLE.sh (`. /opt/oracle/sb.sh`). `sb_<command>` runs the
# command in the form the arm in $ARM uses, so an oracle never branches on $ARM:
#   sb_start; sb_db_query "select 1"; sb_status -o env

_sb_unknown_arm() {
  echo "sb.sh: unknown ARM '${ARM:-}'" >&2
  return 2
}

sb_init() {
  case "${ARM:-}" in
    postgres) supabase init "$@" ;;
    inplace) supabase init --engine spark "$@" ;;
    ns-full|ns-partial|ns-proxy) supabase spark init "$@" ;;
    flag) supabase init --spark "$@" ;;
    *) _sb_unknown_arm ;;
  esac
}

sb_start() {
  case "${ARM:-}" in
    postgres|inplace) supabase start "$@" ;;
    ns-full|ns-partial|ns-proxy) supabase spark start "$@" ;;
    flag) supabase start --spark "$@" ;;
    *) _sb_unknown_arm ;;
  esac
}

sb_stop() {
  case "${ARM:-}" in
    postgres|inplace) supabase stop "$@" ;;
    ns-full|ns-partial|ns-proxy) supabase spark stop "$@" ;;
    flag) supabase stop --spark "$@" ;;
    *) _sb_unknown_arm ;;
  esac
}

sb_status() {
  case "${ARM:-}" in
    postgres|inplace) supabase status "$@" ;;
    ns-full|ns-partial|ns-proxy) supabase spark status "$@" ;;
    flag) supabase status --spark "$@" ;;
    *) _sb_unknown_arm ;;
  esac
}

sb_db_query() {
  case "${ARM:-}" in
    postgres|inplace) supabase db query "$@" ;;
    ns-full|ns-partial|ns-proxy) supabase spark db query "$@" ;;
    flag) supabase db query --spark "$@" ;;
    *) _sb_unknown_arm ;;
  esac
}

sb_db_push() {
  case "${ARM:-}" in
    postgres|inplace) supabase db push "$@" ;;
    ns-full|ns-partial|ns-proxy) supabase spark db push "$@" ;;
    flag) supabase db push --spark "$@" ;;
    *) _sb_unknown_arm ;;
  esac
}

sb_db_diff() {
  case "${ARM:-}" in
    postgres|inplace) supabase db diff "$@" ;;
    ns-full|ns-partial|ns-proxy) supabase spark db diff "$@" ;;
    flag) supabase db diff --spark "$@" ;;
    *) _sb_unknown_arm ;;
  esac
}

sb_db_pull() {
  case "${ARM:-}" in
    postgres|inplace) supabase db pull "$@" ;;
    ns-full|ns-partial|ns-proxy) supabase spark db pull "$@" ;;
    flag) supabase db pull --spark "$@" ;;
    *) _sb_unknown_arm ;;
  esac
}

sb_db_reset() {
  case "${ARM:-}" in
    postgres|inplace) supabase db reset "$@" ;;
    ns-full|ns-partial|ns-proxy) supabase spark db reset "$@" ;;
    flag) supabase db reset --spark "$@" ;;
    *) _sb_unknown_arm ;;
  esac
}

sb_migration_new() {
  case "${ARM:-}" in
    postgres|inplace) supabase migration new "$@" ;;
    ns-full|ns-partial|ns-proxy) supabase spark migration new "$@" ;;
    flag) supabase migration new --spark "$@" ;;
    *) _sb_unknown_arm ;;
  esac
}

sb_migration_list() {
  case "${ARM:-}" in
    postgres|inplace) supabase migration list "$@" ;;
    ns-full|ns-partial|ns-proxy) supabase spark migration list "$@" ;;
    flag) supabase migration list --spark "$@" ;;
    *) _sb_unknown_arm ;;
  esac
}

sb_migration_fetch() {
  case "${ARM:-}" in
    postgres|inplace) supabase migration fetch "$@" ;;
    ns-full|ns-partial|ns-proxy) supabase spark migration fetch "$@" ;;
    flag) supabase migration fetch --spark "$@" ;;
    *) _sb_unknown_arm ;;
  esac
}

sb_gen_types() {
  case "${ARM:-}" in
    postgres|inplace) supabase gen types "$@" ;;
    ns-full|ns-partial|ns-proxy) supabase spark gen types "$@" ;;
    flag) supabase gen types --spark "$@" ;;
    *) _sb_unknown_arm ;;
  esac
}

sb_stack_destroy() {
  case "${ARM:-}" in
    postgres|inplace) supabase stack destroy "$@" ;;
    ns-full|ns-partial|ns-proxy) supabase spark stack destroy "$@" ;;
    flag) supabase stack destroy --spark "$@" ;;
    *) _sb_unknown_arm ;;
  esac
}

sb_link() {
  case "${ARM:-}" in
    postgres|inplace|ns-partial|flag) supabase link "$@" ;;
    ns-full|ns-proxy) supabase spark link "$@" ;;
    *) _sb_unknown_arm ;;
  esac
}

sb_login() {
  case "${ARM:-}" in
    postgres|inplace|ns-partial|flag) supabase login "$@" ;;
    ns-full|ns-proxy) supabase spark login "$@" ;;
    *) _sb_unknown_arm ;;
  esac
}

sb_projects() {
  case "${ARM:-}" in
    postgres|inplace|ns-partial|flag) supabase projects "$@" ;;
    ns-full|ns-proxy) supabase spark projects "$@" ;;
    *) _sb_unknown_arm ;;
  esac
}

sb_orgs() {
  case "${ARM:-}" in
    postgres|inplace|ns-partial|flag) supabase orgs "$@" ;;
    ns-full|ns-proxy) supabase spark orgs "$@" ;;
    *) _sb_unknown_arm ;;
  esac
}

sb_orgs_create() {
  case "${ARM:-}" in
    postgres|inplace|ns-partial|flag) supabase orgs create "$@" ;;
    ns-full|ns-proxy) supabase spark orgs create "$@" ;;
    *) _sb_unknown_arm ;;
  esac
}

sb_orgs_list() {
  case "${ARM:-}" in
    postgres|inplace|ns-partial|flag) supabase orgs list "$@" ;;
    ns-full|ns-proxy) supabase spark orgs list "$@" ;;
    *) _sb_unknown_arm ;;
  esac
}

sb_projects_api_keys() {
  case "${ARM:-}" in
    postgres|inplace|ns-partial|flag) supabase projects api-keys "$@" ;;
    ns-full|ns-proxy) supabase spark projects api-keys "$@" ;;
    *) _sb_unknown_arm ;;
  esac
}

sb_projects_create() {
  case "${ARM:-}" in
    postgres|inplace|ns-partial|flag) supabase projects create "$@" ;;
    ns-full|ns-proxy) supabase spark projects create "$@" ;;
    *) _sb_unknown_arm ;;
  esac
}

sb_projects_delete() {
  case "${ARM:-}" in
    postgres|inplace|ns-partial|flag) supabase projects delete "$@" ;;
    ns-full|ns-proxy) supabase spark projects delete "$@" ;;
    *) _sb_unknown_arm ;;
  esac
}

sb_projects_list() {
  case "${ARM:-}" in
    postgres|inplace|ns-partial|flag) supabase projects list "$@" ;;
    ns-full|ns-proxy) supabase spark projects list "$@" ;;
    *) _sb_unknown_arm ;;
  esac
}

sb_test_db() {
  case "${ARM:-}" in
    postgres|inplace|ns-full|ns-partial|ns-proxy|flag) supabase test db "$@" ;;
    *) _sb_unknown_arm ;;
  esac
}
