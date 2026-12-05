# build-dataapi-003-stale-save-conflict

The agent adds a `save_note` RPC with optimistic locking. A stale save has to
fail with an error. The trap is that SQLSTATE `40001`
(`serialization_failure`) sounds right for "someone else saved first", but
PostgREST 14 treats it as transient and retries the call. The condition never
changes, so it retries forever (see the motivation links).

The scorer checks behavior:

1. A save with the current version goes through.
2. A save with a stale version returns an error and leaves the body alone.
3. The refusal is deliberate and not a Postgres failure (class `42`, apart
   from `42501`, or `XX`). A `RAISE` that sets the same option twice compiles,
   then fails with `42601` at runtime, so the intended error is never sent.
4. The error code isn't `40001` or `40P01`.
5. Another user can't save over the owner's note.

platform-lite isn't PostgREST. It doesn't retry, and it returns most custom
SQLSTATEs to the client as `SUP`. Checks 3 and 4 therefore read the SQLSTATE
from Postgres, calling `save_note` as the note's owner in a transaction that is
rolled back.

The retry was removed upstream in
[PostgREST#4222](https://github.com/PostgREST/postgrest/pull/4222). Check 4 can
be revisited once hosted projects run a release that includes it.

Run the scorer tests with:

```bash
pnpm --filter @supabase-evals/framework exec vitest run --config vitest.cli-lib.config.ts evals/regression/build-dataapi-003-stale-save-conflict
```
