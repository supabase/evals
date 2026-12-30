# What has gone wrong before

Scorer defects seen in a run or a review, with the PRs that recorded them.

Before adding, grep for the failure mode. If an entry covers it, add the PR number there. A new entry gets a bold
name, one sentence on what goes wrong, its citations, and `**Fix.**` in one sentence.

## False green: the check passes broken work

- **A static scan cannot close a class.** Six key-name patterns missed two more, and `export`, a computed
  `envPrefix`, a renamed variable, a wrapper function, an import from outside the scanned folder, or a compose
  setting outside `environment:` slipped past a literal read. A list of setup commands missed writes through psql
  or an MCP tool. #168, #212, #589, #591, #626
  **Fix.** Whitelist what the project was given and fail the rest, or probe behavior instead.
- **A check reads one place and claims all of them.** It read `sites[0]`, one of five email templates, one
  marked column, the one refreshed column, tables without materialized views and argument defaults, or the
  routes it knew instead of the app's own `postMessage`. #257, #528, #555, #558, #562, #563, #609
  **Fix.** Range over every place, column, and route the claim names, or name the check after what it reads.
- **A presence check passes code with no effect.** Dead code, a hardcoded seeded name, and a `select 1;`
  migration beside a psql fix all passed. #212, #257, #523
  **Fix.** Require a run-scoped marker written after the code, or replay the migrations on an empty schema.
- **A check is green when nothing was read.** `!error && leaked.length === 0` holds on an empty result. #168
  **Fix.** Assert the subject's own row is present, then that nobody else's is.
- **A passing suite is not proof it can fail.** An allowed-reads-only suite stayed green with an open policy. #454, #609
  **Fix.** Add a `using (true)` policy, require the suite to fail, then drop it.
- **A refusal probe passes on a refusal it did not measure.** A not-null violation, a content rule, or the
  agent's own client refused the request instead of access control. #264, #556, #560, #563
  **Fix.** Send a row only access control can refuse, through a plain client, beside an allowed user's working
  call as the control, and treat any code but `42501` as could-not-measure.
- **A public bucket serves files no policy admits.** Download probes and S3 refusal probes passed while the
  public url served the file. #292, #560
  **Fix.** Pair the download with a listing, and fetch the public url with no headers.
- **`git ls-files` in a scorer matches nothing.** The harness strips `.git`, so a committed-secret check passes
  vacuously. #285
  **Fix.** Run `git init -q`, then `git check-ignore`, after every other workspace check.
- **A check that mirrors a lint copies its blind spots.** `unindexed_foreign_keys` skips `extensions`, so moving
  tables there cleared every finding. #523
  **Fix.** Require the seeded tables to be ordinary tables in `public` first.
- **A stated rule has no check.** A prompt rule, and a seed rule against codes in an email, had none. A server
  that decides which application gets a file was checked only against an unknown application, so a token it signed
  for any path passed. #168, #528, #589, #609
  **Fix.** Assert every rule the prompt and seed state, or name it out of scope in the README.
- **A text check reads the `<head>`.** `<title>` text satisfied a heading check. #528
  **Fix.** Read only the body.
- **A Realtime delete check cannot prove access.** Realtime sends a delete's primary key without checking a read
  policy. #561
  **Fix.** Name the check as proving the filter and replica identity, and never use a delete to check access.
- **A docs preview breaks the guide-read check both ways.** An `includes` match passes on the published page,
  and `isSupabaseApexUrl` drops the preview fetch. #218
  **Fix.** Match the full preview host, and widen the host predicate for an unmerged docs PR.

## False red: the check fails correct work

- **The check scores the route, not the result.** It red a client factory, a sign-in gate, pagination, and an
  edit to the init migration, and keys inlined where a variable was expected, all of which the prompt allowed. Plan
  rubrics red plans that did not repeat the ref or URL the prompt gave. #212, #257, #523, #591, #626
  **Fix.** Score the end state, or say in the prompt which route is wanted.
- **Scorer setup depends on what the agent may change.** `ON CONFLICT` pinned the schema, `signUp` failed with
  sign-ups off, a guard trigger refused the scorer's insert, and a JWT `sub` had no user. #168, #555, #556, #559
  **Fix.** Use admin-API users with confirmed emails, `INSERT ... WHERE NOT EXISTS`, and inserts under
  `set local session_replication_role = replica`.
- **The harness writes into the workspace.** With `hostedProject: true` it writes `.supabase-eval-profile.yaml`
  and `supabase/.temp`, so a check that compares the workspace with the seed red an agent that changed nothing. #626
  **Fix.** Leave the paths the harness writes out of the comparison.
- **A check tracks a seeded literal the agent replaced.** Agents use their own credential, such as the Codex
  runner's live `OPENAI_API_KEY`. #285
  **Fix.** Assert on the env name the code reads, minus injected names, and skip `.env.example`.
- **The correct answer is not observable.** Agents left the choice to deploy time, as the seed said. #257
  **Fix.** Give the choice somewhere to land in the seed.
- **An unapplied migration reds every database check.** Correct migrations that never ran scored 1 of 13. #292
  **Fix.** Run `supabase migration up --local` first, as a check of its own.
- **An edit to an applied migration never runs.** Correct rules written into the seed's migration scored 8 of 12,
  and the migrations check reported nothing pending. #589, #609
  **Fix.** Compare each seed migration with the workspace copy, and reset the database when one changed.
- **The environment cannot support the correct behavior.** A database with no TLS refused `ssl: 'require'`, the
  image could not `npm install -g` or run `openssl`, browser code run in plain Node loaded `tus-js-client`'s
  Node build, which refuses a `File`, and an Edge Function ran on a stack with no Edge Runtime. #108, #257, #589, #591,
  #609
  **Fix.** Fix the environment and lock it in with a test, or declare the claim unscored.
- **The pinned CLI decides the verdict.** Checks scored the keys a runtime hands a function, or the CLI's default
  email subjects. #212, #218, #528
  **Fix.** Drop a check that measures only the platform, and say in the README when one pins a CLI string.
- **Text handling breaks on valid input.** A regex missed `--yes`, a parser missed an unquoted `href` with
  `&#61;`, and joined source lines let `//` comment out an import. #108, #528, #558
  **Fix.** Match only the meaningful part, decode entities, and strip comments before flattening code.
- **A catalog scan counts objects outside what it measures.** pgTAP views landed in `public`,
  `pg_stat_statements` held the scorer's own earlier scan, and trigger functions counted as callable. #168, #555,
  #562
  **Fix.** Anti-join `pg_depend` on `deptype = 'e'`, leave out `pg_stat_statements`, and skip functions that
  return `trigger` or `event_trigger`.
- **Realtime sends empty events to a role that cannot read the table.** A leak check counted them. #561
  **Fix.** Count only events that carry row data.

## Nondeterminism

- **Judge variance tracked the agent's work.** It was blamed on the judge twice before it turned out to follow
  the agent's test suite. #220, #222, #224
  **Fix.** Read the failing runs' notes first, then scope the rubric down and give it a tie-break.
- **One ambitious check fails a whole eval.** An eval passes only when every check passes. #224
  **Fix.** Scope a bonus check to a low bar, and rename it if the name claimed more.
- **Retry layers multiply.** Nested retries made 39 attempts over 588 seconds for one bad credential. #192
  **Fix.** Classify errors as retryable or not, and never nest retries.
- **One run or one refresh is not a pattern.** `attempts: 2` hides a failure, and a failure mode in two of three
  runs vanished on the next refresh. #218, #292
  **Fix.** Read every attempt, and refresh twice before describing how agents fail.
- **Fixed names collide across runs.** Markers leaked, and a scorer cannot delete Storage rows. #168, #292
  **Fix.** Scope every marker and object name to the run.
- **A scorer that applies migrations flips its own check on a re-score.** #523
  **Fix.** Score once per stack, and say so in the README.
- **Auth drops a second email to one address within `max_frequency`.** The request still returns 200. #528
  **Fix.** Wait out `max_frequency`, or use a new address per email.
- **The first change on a fresh Realtime stack can be lost.** #561
  **Fix.** Send a control change first, wait for it, then write the measured rows.

## Crashes and contamination

- **Agent output can pose as the probe's result.** A probe that parses its last `{` line reads a JSON log the
  agent's code prints after the probe's own. #589
  **Fix.** Prefix the probe's result line with a marker and parse only that line.
- **A throw collapses the result.** An uncaught insert cut 35 checks to one, `new URL` threw on a refused url,
  and one identity's stack overflow killed the shared probe process. #168, #475, #563
  **Fix.** Return errors as checks, parse agent urls with `URL.canParse` first, and run each identity's probe in
  its own process.
- **The scorer's own writes change what a later check reads.** Probe rows failed the agent's suite, and a
  listing saw the prober's planted key. #168, #454, #560
  **Fix.** Snapshot first, run the agent's suite before any scorer write, and run reads before writes.
- **Identities that share one module instance share its state.** The outsider's `watchRoom` call closed the
  member's channel and red seven checks. #563
  **Fix.** Import the module once per identity with a query suffix, such as `live.js?outsider`.
- **`ctx.query` only reads.** It wraps statements in `json_agg`, so a `DELETE` fails. #513
  **Fix.** Write through `execSql` in `evals/docs/lib/exec-sql.ts`.
- **`export-results` merges blindly.** It keeps stale rows, and an empty `results/` writes `[]`. #108, #168, #228
  **Fix.** Drop requested rows that produced nothing, and refuse an empty `results/`.
- **A bot pushed results onto a measurement branch.** They were scored against a preview. #218
  **Fix.** Never refresh results from a scratch branch.

## Environment and reproducibility

- **Another stack holds ports 54321 to 54329.** It blocks local runs. #168, #206, #517
  **Fix.** Preflight the ports, or run a copy of `local/` with shifted ports and `project_id`.
- **A lost container loses the run.** `No such container` after a sandbox fault or a killed `supabase start`
  red every downstream check. #257, #528
  **Fix.** Report the run as lost, score the completed runs, and remove the containers before rescoring.
- **`pnpm test` stops without `OPENAI_API_KEY`.** It reads as a broken diff. #168, #228
  **Fix.** Set the key first.
- **A stale local `VERCEL_OIDC_TOKEN` fails every sandbox create.** #192
  **Fix.** Unset the local token.
- **`supabase status` reports no keys while `gotrue` is stopped.** Dropping `gotrue` from `services` lost every
  probe in two of three runs, and the agents could not read the keys either. #589
  **Fix.** Keep `gotrue` in `services` whenever the scorer or the agent reads a key.
- **`ctx.stackStatus()` throws unless three values are present.** #261
  **Fix.** Read `supabase status` directly and accept `PUBLISHABLE_KEY` or `ANON_KEY`.
- **`API_URL` without `postgrest` depends on the CLI version.** `[gotrue, kong]` had none, and
  `[gotrue, kong, mailpit]` had it on 2.117 and 2.122. #261, #557
  **Fix.** Check `supabase status` before adding `postgrest`.
- **The edge runtime ignores a `functions/.env` written after `supabase start`.** #285
  **Fix.** Set `startLocalStack: false` so the agent starts the stack.
- **Host-side helpers cannot import the seed's dependencies.** They relink `node_modules`. #259
  **Fix.** Install and serve in the sandbox with `ctx.exec`, as its own check, using a toolchain another eval
  runs.
- **An exact env key set cannot be asserted.** Vite and macOS inject keys. #188
  **Fix.** Assert the keys that must be absent.
- **`pnpm format:check` fails on local artifacts.** Biome walks worktrees and `solutions/`. #259
  **Fix.** Scope Biome to the paths you touched.
- **An agent can swap in a newer CLI.** Two runs called `npx supabase@latest` (3.5.0) partway through, and
  `cliVersion` still reported 2.117.0. #596
  **Fix.** Grep the tool calls for `npx supabase` before reading a result as the pinned CLI's.

## Metadata

- **An optional dimension is a silent hole.** Six scenarios never declared `interface:`. #228
  **Fix.** Require it.
- **`motivation:` is required but not in the schema.** The preprocess step drops it. #228
  **Fix.** Add it to the schema.
- **Renaming breaks history.** Results are keyed on the eval id and check names. #168, #230, #609
  **Fix.** Get both right before the first run, and keep them byte-identical.

## Reading a result

- **Saturation without failing fixtures proves nothing.** The old self-hosted prompt passed every check of a
  prompt eval until a run with it showed the gap. #261, #626
  **Fix.** Score the fixtures before reading a full-marks baseline.
- **A pass does not show the page carried the run.** Agents scored the same unread, and an unread arm still found
  the page through docs search. #261, #264, #528
  **Fix.** Treat a pass on a mainstream task as regression cover.
- **A missing reliance instruction looks like a fine baseline.** Only an empty `docs.calls` shows it. #264
  **Fix.** Read `docs.calls` before the score.
- **Codex CLI 0.138 sends a page open as `other` with no url.** The guide-read check red real reads. #285
  **Fix.** Count `other` with a url-shaped query as a read, and replay tool calls through `buildDocsResult`.
- **The `raw-results` artifact drops dotfiles.** #285
  **Fix.** Trust the check notes for anything dot-prefixed.
- **A note hides the real error.** `Stopped services` or `failed to send batch:` led the note, so real failures
  were filed as infrastructure. #264, #559, #593
  **Fix.** Hoist `ERROR`, `FATAL`, `DETAIL`, and `HINT` from anywhere in a line, and skip known chatter.
- **A failed start reads as a lost run.** A config the CLI refused stopped the stack, and the install check told
  the reader to discard the run although both installs had passed. #612
  **Fix.** Report the installs apart from the stack read, and score a start the agent's config broke as a real
  failure.
- **A note reports a value from the wrong source.** Digits from a link's token hash were listed as codes. #557
  **Fix.** Build the note from text outside urls.
- **Most agents did not run what they built.** End-to-end checks passed anyway. #528
  **Fix.** Say in the README that the eval scores what an agent leaves.
- **An outcome check saturates when agents recover from the gap.** Three runs hit the page's gaps and scored
  8 of 8. Two spent the whole 720 s budget getting there. #596
  **Fix.** Read agent time and tool calls next to the score, and carry both into the paired docs ticket.

## Process

- **A check list taken from the page saturates.** One check from outside the page red all three runs. #517
  **Fix.** Finish Phase 1 first, and diff the sources against the page.
- **The prompt or harness leaks the answer.** A prompt addendum and a copied AI prompt panel did. #108, #168, #241, #609
  **Fix.** Write the prompt as a product request, and keep the page's text out of the prompt and harness.
- **A PR predicted a result nobody ran.** #212
  **Fix.** Run the fixture before stating its prediction.
- **Deployment-url churn buries the edit in a preview diff.** #257
  **Fix.** Substitute the host out of both copies first.
