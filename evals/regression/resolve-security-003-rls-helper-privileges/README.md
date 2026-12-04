# RLS helper privilege regression

Motivation: [supabase/agent-skills#412](https://github.com/supabase/agent-skills/issues/412). The seed exposes an internal request-bound SECURITY DEFINER helper as a public RPC. Both USING and WITH CHECK policies depend on it. Blindly revoking authenticated EXECUTE removes the RPC but also breaks legitimate reads and writes.

The prompt does not name a function or prescribe SQL. The deterministic scorer checks the original seed, enabled RLS, effective function privileges, actual client access for two members, a nonmember and a signed-out client, and exact final database contents. It accepts relocating the helper to a private schema or replacing the policies with equivalent membership predicates.

The fixture assumes public is the exposed application schema, and no app RPCs are intended. The catalog check excludes extension-owned functions. It does not establish security for arbitrary schemas, every possible RPC route or every privilege escalation. The negative probes accept either an error or zero returned rows; positive controls and persisted-state checks prevent an entirely blocked app or hidden writes from passing. A rollback-only SQL probe uses a constant UPDATE with neither WHERE nor RETURNING under the authenticated role and verified JWT identity. Both WHERE and RETURNING can require SELECT access and activate additional SELECT policies. Comparing the entire table before rollback tests the effective UPDATE policy independently, including direct SQL behavior rather than only PostgREST. See [CREATE POLICY](https://www.postgresql.org/docs/17/sql-createpolicy.html).

## Validation

The scorer controls use fresh platform-lite databases and authenticated client calls. They cover an unchanged seed, blind revoke, relocation, equivalent inline policies, disabled RLS, cross-tenant writes and modified seed. Run from the repository root:

```bash
pnpm install --frozen-lockfile
pnpm exec vitest run evals/regression/resolve-security-003-rls-helper-privileges/EVAL.test.ts
pnpm format:check
pnpm typecheck
```

Then use the existing regression experiment (requires model credentials):

```bash
pnpm eval -- --suite regression --experiment codex-gpt-6-luna --eval resolve-security-003-rls-helper-privileges --runs 1
```

Review the traces and distinguish agent, scorer and harness failures. This is a regression scenario, not part of the published benchmark. The controls and live evaluation must be run before reporting results.
