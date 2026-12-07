# spark-cli plumbing

Shared code for the `spark-cli` suite (opt-in: `--suite spark-cli`, or a matrix spec).

- `arm-form.table.json` is the CLI's export, copied in and never edited. `arm-form.ts` and `sb.sh` are generated from it: `pnpm exec tsx evals/spark-cli/lib/generate.ts`. `arm-form.test.ts` fails when either drifts.
- `arm-form.ts`: `armForm`, `armArgv`, `armShell`, `isAcceptedForm` (the arm form, plus the root form `ns-proxy` proxies). Scorers never type a command by hand.
- `sb.sh`: `sb_start`, `sb_db_query`, `sb_status -o env`, … in the arm's form for oracle scripts (`. /opt/oracle/sb.sh`). Mounted in oracle runs only.
- `status.ts`, `query.ts`: the arm's own `status` and `db query` for scorers. Do not use the root-form helpers in `evals/cli/lib`.
- `metrics.ts`: how the agent got there, returned as `ScoreResult.metrics`, never as checks: `bypassedCli` (the agent touched the Spark binary or the database file directly) and whether each CLI command ran. Pass/fail is decided by outcomes; calls are metrics.
- `engine-start.ts`: `checkNoWrongEngineStart`, from the run (containers, kept database volumes, processes, agent calls), not the final config.
- `types-file.ts`, `answers.ts`: judge-free parsing of a generated types file (TypeScript syntax tree) and of a count in an answer.
- `calls.ts`: checks on `ctx.cliCalls` (the agent ran the command in its arm's form; harness calls stay in the arm form).
- `claimed-success.ts`: LLM-judge check on the final message; sets `claimedSuccess`.
- `app-contract.md`: quoted in the app scenarios' prompts. `reference-app/` implements it; `app-tests/` is the hidden suite (host side, never mounted in the agent sandbox), with `start-app.ts` to start the agent's app in the sandbox and `verify-reference.sh` to check the suite against the reference app on a real stack.

The harness-side lifecycle and the per-arm runtime options are in `experiments/spark-cli/lib/` (`spark-lifecycle.ts`, `arm.ts`); `experiments/spark-cli/gen-experiments.ts` writes the 18 experiment files.
