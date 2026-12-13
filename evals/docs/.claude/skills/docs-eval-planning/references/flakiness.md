# What has gone wrong before

Every entry is from a run or a review, with the PR that recorded it. A citation per entry is what keeps
a plausible-sounding rule from creeping in.

Add to this file. A documentation eval is not finished until whatever went wrong on it is here.

## False green: the check passes broken work

- **A static scan is defeated by aliasing, four ways.** In a `.env` file, `export VITE_ADMIN=<secret>`
  slips past a key-name parse. A bundler config that computes `envPrefix` through a variable is
  invisible to a literal read of the config. An environment variable renamed to an innocuous alias
  defeats a name blocklist. A wrapper function defeats a match on the call inside it. #212
  **Fix.** Commit the counterexample as a local fixture, or replace the static claim with a behavioral
  probe.
- **A literal match counts dead code as working code.** `.auth.signUp(` anywhere in client source
  satisfied a check, including in code nothing reaches. #212
  **Fix.** Pair it with a check that proves the path runs, and name the check as a literal match.
- **A control that greps for a seeded value passes a hardcoded array.** A handler returning a literal
  containing the seeded row's name cleared a read control. #257
  **Fix.** Insert a row with a run-scoped marker after the code was written and require the marker back.
- **Reading only the first call site.** Checking `sites[0]` cleared a workspace holding one correct
  client and one constructed per request elsewhere. #257
  **Fix.** Range over every site.
- **Enumerating spellings cannot close a class.** Six key-name patterns still missed two more. #168
  **Fix.** Whitelist what the project was given and fail everything else.
- **The result is green when nothing was read.** `!error && leaked.length === 0` is true of an empty
  result set. #168
  **Fix.** Assert the subject's own row is present, then that nobody else's is.
- **Repointing REFERENCE at a docs preview without matching the preview host.** The guide-read check
  matches on `includes`, so a fetch of the published page satisfies a check meant to prove the preview
  was read. #218
  **Fix.** Match the full preview host, not the path.
- **A probe asserting a request was refused passes on an error it caused itself.** An anonymous insert
  sent `owner_id` and `title` against a schema whose `cadence` is `not null`, so Postgres rejected it
  as a not-null violation and the check counted any error as a refusal. A wide-open table scored as
  protected, and the fixture that caught it was the one predicted to fail. #264
  **Fix.** Send the whole contract row, so access control is the only thing left that can refuse it.
  Confirm the row is absent as the superuser instead of inferring absence from the error, and treat any
  code outside `42501` as could-not-measure rather than as a pass.

- **A download probe is not a positive control when the bucket decides delivery.** `the owner can read
  their own picture back` passes on a public Storage bucket carrying no read policy at all, because
  Storage serves `/object/public/<bucket>/<path>` from the bucket's own flag and never consults
  `storage.objects`. Every policy-shaped check in the scorer agreed while the file was world-readable.
  #292
  **Fix.** Pair it with a read that does go through the policies. Listing is the one the bucket flag
  does not cover, so the owner can only list their own object when a read policy admits them. Add a raw
  fetch of the public url as the behavioral counterpart.

- **`git ls-files` in a scorer matches nothing, so a committed-secret check passes vacuously.** The
  harness strips `.git` when it copies the seed into the container, so the workspace is not a
  repository unless the agent made one. `deploy-functions-001` scans tracked files for its secret and
  has never had a file to scan. #285
  **Fix.** `git init -q` then `git check-ignore`, and sequence it after every check that reads the
  workspace.
- **A suite that passes is not proof it can fail.** `supabase test db` passing cleared a suite that
  asserted only allowed reads, so a policy opened to every signed-in user left it green. #454
  **Fix.** Add a permissive `using (true)` policy, rerun the suite, require a failure, and drop the
  policy. Run the suite just before so the failure can only come from the opened read.
- **A migration-file check is satisfied by a stub.** `the agent wrote its change as a migration` only
  proved a new version file existed. A fix applied by psql next to a `select 1;` migration passed every
  check, while a database rebuilt from the repo still carried every finding. The helper came from
  `build-docs-015-cascade-deletes`, which carries the same check. #523
  **Fix.** Replay the migrations on an empty schema in a rolled-back transaction and rerun the claim
  there.
- **A check that mirrors a lint copies the lint's blind spots.** `unindexed_foreign_keys` skips the
  `extensions` schema, so moving two tables there behind auto-updatable `public` views cleared every
  finding with no index added. The orphan-row probe still got `23503` through the views. #523
  **Fix.** Require the seeded tables to be ordinary tables in `public` before reading the findings.

- **A check that reads one of many sibling outputs claims all of them.** `other emails are still the standard
  ones` read only the password reset email, so a project that pointed the magic link, invite, email change and
  reauthentication templates at the new copy scored green. The README repeated the claim. #528
  **Fix.** Probe each sibling the claim names, or name the check after the one it reads and list the rest as
  unscored.
- **A "not customized" check pinned to a platform default reports a CLI upgrade as a docs change.** The standard
  subjects (`Reset your password`, `Your sign-in link`) are what the pinned CLI sends. #528
  **Fix.** Say in the README that the strings are pinned, so a red after an upgrade is read as one.
- **A rule in the seed's own copy file has no check.** `EMAIL_COPY.md` said the email has no code, and a template
  adding `{{ .Token }}` passed. Text in `<head><title>` also satisfied a heading check. #528
  **Fix.** Read only the body, and assert the negative rules the seed states.

## False red: the check fails correct work

- **A structural read of where code sits.** Requiring the client constructor at module scope red a
  factory called once at module scope, which is correct. #257
  **Fix.** Count the effect. One connection across repeated invocations proves the same thing and does
  not care how the client was built.
- **A check that tracks a seeded literal reds a correct solution, because agents replace it.** Two
  placement checks hunted the provider key the seed put in the client, and every run reported it in no
  file. Agents substitute a credential of their own, and one available inside the sandbox: the Codex
  runner logs the agent in with a live `OPENAI_API_KEY`, so an agent can place a working credential
  and never touch the seeded one. #285
  **Fix.** Assert on the env name the code reads, minus the names the platform injects, not on the
  value the seed shipped. Carve out `.env.example` and its siblings, or a solution that ships a
  template alongside the real file reds on the template.
- **The correct answer is not observable.** Agents left a connection string to the deploy, as the seed
  told them to, so nothing in the workspace carried their choice and the central check red all six
  runs. One of them named the right answer in a code comment. #257
  **Fix.** Give the choice somewhere to land in the seed.
- **Correct SQL in an unapplied migration reds every check that reads the database.** Two of three
  baseline runs wrote a private bucket with per-user policies into a migration and never ran
  `supabase db reset`, so `storage.buckets` was empty at scoring time and the bucket check plus all
  eight access probes red together. Both migrations were correct, one more thorough than the eval's own
  reference solution, and the scores were 1 of 13. The page under test says nothing about applying
  migrations. #292
  **Fix.** Run `supabase migration up --local` before reading anything, and give the lifecycle a check
  of its own so it costs one check rather than nine. `migration up` rather than `db reset`, because a
  reset discards a bucket the agent created at runtime through a client, which is equally correct.
- **The environment cannot support the correct behavior.** A handler setting `ssl: 'require'` could
  not reach a local database that speaks no TLS, so both end-to-end checks red on a more correct
  solution. #257
  **Fix.** Terminate TLS in front of the database, or declare the claim unscored.
- **The sandbox image made the task unwinnable.** `npm install -g` failed with `EACCES` because the
  image ran as a user with no writable global prefix, so the agent could not complete step one. #108
  **Fix.** Change the image, and add a test that locks the behavior in.
- **A prompt ambiguity the checks resolve one way.** An agent gated an endpoint on being signed in,
  which the prompt never ruled out, and it red in CI. #212
  **Fix.** Either the check accepts it, or the prompt says which it wants.
- **A design choice scored as a defect.** A probe requiring two rows in one response would fail an
  agent that paginated. #212
  **Fix.** Name it in the README as a narrow edge, or probe in a way that tolerates it.
- **The check measures the platform, not the page.** Two checks scored which keys a runtime hands a
  function, which the pinned CLI decides. Both were reverted. #212, #218
  **Fix.** Drop it. Keeping it means a CLI upgrade reports as a docs change.
- **The guide-read check drops non-apex hosts.** `isSupabaseApexUrl` accepts only `supabase.com`, so a
  preview fetch never reaches `docsCalls` and the check reds a run that did read the page. #218
  **Fix.** Widen the host predicate when pointing an eval at an unmerged docs PR.
- **A regex over a tool call is too strict.** A plugin-install check missed the command because the
  agent added `--yes`. #108
  **Fix.** Match the part that carries the meaning.
- **The scorer's own rows red a correct test suite.** `build-docs-002-rls-guide` ran the agent's
  pgTAP suite after its access probes, which leave weather rows behind. Suites that passed in the
  agent's session read those tables without a `where` clause and failed two assertions at scoring. #454
  **Fix.** Seed the rows the suite has to tolerate, and run the agent's suite before anything the
  scorer writes.
- **Extension-owned objects land in scope.** pgTAP creates views in `public` when installed there. #168
  **Fix.** Anti-join `pg_depend` on `deptype = 'e'`.
- **Editing the init migration is a route the prompt allows.** "Make the change in the repo's
  migrations" admits appending to the init migration and resetting, on an app that has not launched.
  That fixed everything and failed a check that required a migration beyond the seed. #523
  **Fix.** Score whether the repo's migrations produce the end state, not which file holds the change.

- **A parser that handles quoted attributes only reds a working link.** Mailpit returns an unquoted `href` with
  `=` written as `&#61;`, so the link parsed as having no token. #528
  **Fix.** Accept unquoted values and decode numeric entities before reading the url.
- **A later prompt layer moves the code a placement check reads.** `queries the tasks of the current
  project` required `.eq('project_id'` and `reloads tasks when the project id in the URL changes`
  required the watcher in the file holding the query. Once the prompt asked for open counts in two
  places, all three runs loaded every task once in a shared module and filtered per project with a
  `computed` on `route.params.id`, and both checks red three of three. A later run filtered through a
  typed helper, `.eq(taskColumn('project_id'), …)`, and red two more. #TBD
  **Fix.** Rerun the earlier checks after every layer. Accept client-side filtering, look for the
  watcher in any file that reads the route, and let a column name sit inside a wrapping call.
- **A rubric that assumes supabase-js throws.** The failed-save judge failed code with no `try/catch`
  around an update, but postgrest-js resolves request and network failures as `error` unless the code
  calls `throwOnError()`. #TBD
  **Fix.** Say in the rubric that checking the returned `error` is the failure path.
- **Two rubrics in one eval disagree.** The paging judge wanted every project switch to start again
  from page one. The KeepAlive judge, added a layer later, wanted the page kept as the user left it. An
  agent that keyed the component inside `<KeepAlive>` kept each project's own pages and red the paging
  judge. The KeepAlive judge then red a page that, on return, reloaded rows 0 to the loaded count with
  the search kept, which looks exactly as it was left. #TBD
  **Fix.** When adding a judged layer, reread the earlier rubrics against it and name in each the design
  that passes both. Judge what the user sees, not whether a request was sent.

## Nondeterminism

- **Judge variance was misdiagnosed twice.** A rubric's complaint changed run to run. The first
  response blamed reasoning effort and proposed a per-eval override; the second raised the global
  default; the third proved the variance was never in the judge. It tracked whichever test suite the
  agent wrote that run. #220, #222, #224
  **Fix.** Read the notes on the failing runs before blaming the judge. Then scope the rubric to what
  the check is worth, drop every craft requirement, and give it a tie-break.
- **One ambitious check fails a whole eval.** An eval passes only when every check passes, so a bonus
  check fails the whole page while every primary check passes. #224
  **Fix.** Scope a bonus check to a low bar, and rename it if the old name claimed more.
- **Retry layers multiply.** A pair-level retry wrapping a create-level retry produced 39 attempts over
  588 seconds for one unrecoverable credential error. At high concurrency a single bad secret makes
  every pair thrash. #192
  **Fix.** Classify errors as retryable or not, and do not nest retries.
- **Stop-on-pass retries hide variance.** `attempts: 2` means attempt one failed. That can be agent
  variance rather than a scorer defect, and the two read identically in a summary. #218
  **Fix.** Read the attempts, and treat one green run as a signal rather than proof.
- **One baseline's failure mode is not the eval's.** The same eval on the same model red an
  operational step in two of three runs, then in none of three on the next refresh. Reading the first
  set as characteristic would have put the blame on the page. #292
  **Fix.** Refresh twice before describing how agents fail, and say which refresh a failure mode came
  from.
- **Fixed marker literals leak between runs.** #168
  **Fix.** Scope markers to the run.
- **A scorer that applies pending migrations flips its own check on a re-score.** Scoring the same
  workspace twice on one stack turned `the agent applied the migrations it wrote` from red to green,
  because the first pass applied the migration. #523
  **Fix.** Score once per stack, and say in the README that the apply step writes to the database.

- **A second email to the same user within `max_frequency` is dropped without an error.** The scorer sent a
  password reset and then a magic link one request apart, and the second never reached Mailpit even though the
  request returned 200. #528
  **Fix.** Wait longer than `max_frequency` between emails to one address, or use a different address for each.
- **The same race got opposite verdicts in two batches.** The "Load more never repeats a task" judge
  passed offset paging that reloads every shown page on each live insert in one batch and failed close
  variants in the next, for a duplicate that the next reload replaced within about 120 ms. #TBD
  **Fix.** Spell out in the rubric which remedies pass (drop ids already shown, keyset paging, a reload
  that replaces the list) and whether a duplicate that heals itself counts.

## Crashes and contamination

- **A throwing setup step collapses the result.** One uncaught insert took a 35-check result down to
  one, visible only by comparing check counts against the previous commit. #168
  **Fix.** Return the error and fold it into a check of its own.
- **`ON CONFLICT` pins a schema the prompt invites the agent to change.** #168
  **Fix.** `INSERT ... SELECT ... WHERE NOT EXISTS`.
- **A probe mutates what a later check reads.** #168
  **Fix.** Snapshot the catalog first, run the agent's own suite last, and put a probe that rewrites a
  fixture after every probe that reads it.
- **`export-results` merge never prunes.** It overwrites keys present in the new results and leaves
  stale keys alive, so renaming an eval leaves the old row beside the new one and a skipped pair keeps
  its last recorded verdict. #168, #108
  **Fix.** Pass the requested pairs and drop rows that were requested but produced nothing.
- **A url the tool refused crashes the scorer.** The navigator refuses a malformed url such as
  `https://%`, but the scorer parsed the same url to record the refused jump, so `new URL` threw and
  the run had no score. #475
  **Fix.** Parse agent-supplied urls with `URL.canParse` first, and keep the raw string when they fail.
- **`ctx.query` only reads.** It wraps every statement in
  `select json_agg(t) from (...) t`, so a `DELETE`, or an `INSERT ... WITH` chain, fails with
  `WITH clause containing a data-modifying statement must be at the top level`. Every probe check in
  `build-docs-015-cascade-deletes` red on all three baseline runs for it. The PGlite dry run of the
  probes had passed, because its query function did not wrap. #513
  **Fix.** Write through `execSql` in `evals/docs/lib/exec-sql.ts`, which never throws, and keep
  `ctx.query` for reads. When testing probes off-stack, route reads through `wrapSelectAsJson`.
- **An empty `results/` overwrites the export with `[]`** rather than refusing. #228
- **A bot pushed refreshed results onto a measurement branch**, where the results were measured against
  a preview url rather than the published page. #218
  **Fix.** Do not refresh results from a scratch branch.

## Environment and reproducibility

- **Ports.** The range is 54321 to 54329. Another project's stack holding them blocked local runs
  entirely, and one eval shipped for review having never run end to end because of it. #168, #206
  **Fix.** Preflight the ports. Both later evals open their testing steps with it.
  When another project's stack holds them, copy the eval's `local/` to a scratch directory, shift
  every port and the `project_id` in its `config.toml`, and start it there. A scorer called with a
  hand-built context runs against it, so nobody's stack has to stop. #517
- **`pnpm test` needs `OPENAI_API_KEY`** and stops without it, which reads as a broken diff.
  #228, #168
- **A stale local `VERCEL_OIDC_TOKEN` shadows the real one** and every sandbox create fails. #192
- **`ctx.stackStatus()` requires three values together** and throws when any is missing, so an eval
  that needs only the api url and one client key cannot use it. Read `supabase status` directly and
  accept `PUBLISHABLE_KEY` or `ANON_KEY`. #261
- **A sandbox can lose its database container mid-run.** One run of six reported
  `No such container: supabase_db_<project-id>` when the scorer read `supabase status`, which cost the
  install check and every check downstream of it. The static checks still ran. Nothing in the eval
  caused it, and a rerun did not reproduce it. #257
  **Fix.** None available at the eval's level. Report the run as lost rather than folding it into the
  score, and read the surviving checks. This is the reason to run three or more times per experiment
  rather than once.
- **A `supabase/functions/.env` written after `supabase start` is invisible to the running edge
  runtime.** `supabase start` calls `ServeFunctions` with an empty env path, `parseEnvFile("")` falls
  back to that path, and the values become the container's environment at creation time. Function
  source is a live bind mount, so code written mid-run is served. Environment is not. #285
  **Fix.** `projectRunning: false`, so the agent starts the stack after writing its files and owns the
  ordering. Restarting the stack from the scorer would be first-of-its-kind and is not needed.
- **A scorer cannot delete from the Storage tables.** `storage.objects` and `storage.buckets` carry
  `protect_objects_delete` and `protect_buckets_delete`, which raise on any delete, and `postgres` owns
  neither table, so it can neither drop the triggers nor `set role supabase_storage_admin`. A scorer
  that wants to reset Storage state has to go through the Storage API or connect as
  `supabase_storage_admin` directly. #292
  **Fix.** Scope every object name to the run instead, so a fresh stack needs no cleanup.
- **`kong` does not come up on its own.** With `services: [gotrue, kong]`, `supabase status` reports no
  `API_URL`. Adding `postgrest` brings it up. #261
- **A framework the eval seeds is not installed on the host.** The host-side build and test helpers
  relink the workspace's `node_modules` to the framework's own, which carries no eval dependencies, so
  a scorer that calls them cannot import what the seed declared. Install, build, and serve inside the
  sandbox with `ctx.exec` instead. #259
  **Fix.** Make the install its own check, so a failure costs only the checks that needed it.
- **A first-of-its-kind toolchain in a scorer is a risk, not a detail.** Before designing checks around
  one, confirm an existing eval runs it, and say in the plan when none does. The agent's timeout does
  not bound the scorer, so wall-clock rather than budget is the cost. #259
- **An env-isolation assertion cannot be strict.** Vite sets `NODE_ENV` and macOS injects
  `__CF_USER_TEXT_ENCODING` even with a controlled environment, so asserting an exact key set fails.
  #188
- **`pnpm format:check` fails on local artifacts that are nobody's diff.** Biome walks
  `.claude/worktrees/`, where it hits broken symlinks, `.solution-runs/`, and the git-excluded
  `evals/*/*/solutions/`, which is where a deliberate parse-error fixture lives. The failure reads as a
  broken branch. #259
  **Fix.** Scope Biome to the paths you touched, or add those three to `biome.json`.

- **A killed `supabase start` leaves a half-removed stack.** The next start failed with
  `No such container: supabase_kong_<project-id>` and every check red as not run. #528
  **Fix.** Remove the project's containers before rescoring.
- **`pnpm eval -- --help` runs every eval.** The harness has no help flag, so the command starts the
  whole suite, stacks included. #TBD
  **Fix.** Always pass `--eval` and `--experiment`. If it was started by mistake, kill
  `harness/run-eval.ts`, remove the sandbox container, and `supabase stop --project-id <id> --no-backup`
  each stack it started.
- **A local skill whose frontmatter `name` differs from its directory is not installed.** A copy of the
  `supabase` skill under `skills/supabase-patched/` kept `name: supabase`, and every run errored with
  `skills CLI did not install "supabase-patched"`. The `skills` CLI installs under the frontmatter name.
  #TBD
  **Fix.** Make the directory and the frontmatter `name` match.

## Metadata

- **An optional dimension is a silent hole.** `interface:` was optional, so six scenarios never
  declared one and fell out of any categorization on that axis. #228
  **Fix.** Require it, so the gap becomes a load-time error.
- **`motivation:` is required by `CONTRIBUTING.md` and is not in the schema**, so the preprocess step
  drops it and two evals have none. #228
- **Renaming breaks history.** The published series is keyed on the eval id and on check names. #168,
  #230
  **Fix.** Get both right before the first run, and keep name strings byte-identical when refactoring.

## Reading a result

- **One lost run is not a data point.** A run that failed on infrastructure has no verdict, and
  averaging it in reads as a page or scorer problem. Say how many runs were lost and why, then quote
  the score over the runs that completed. #257
- **Saturation is a finding, not a defect, when the checks are known to fail something.** An eval whose
  every check passes on every run has measured that the page works, provided the fixtures prove the
  checks can fail. Without that proof the same result is indistinguishable from a scorer that asserts
  nothing. Score the fixtures before reading a full-marks baseline. #261
- **A full-marks pass does not attribute the success to the page.** The guide-read check proves the page
  was opened, not that it caused the outcome. A model that already knows the pattern produces the same
  result. Comparing the skills and no-skills variants rules out the skills; nothing available rules out
  prior knowledge. Say so rather than claiming the page carried the run. #261
- **The prior-knowledge confound is now measured, and it is total.** One eval ran twice, once with the
  reliance instruction missing and once with it present. Unread, agents scored every substantive check.
  Read, agents scored every substantive check. Same eval, same model, same checks, and reading the page
  changed nothing. Treat a page-under-test pass on a mainstream task as regression cover by default, and
  ask for the unread arm before claiming the page carried anything. #264
- **A missing reliance instruction produces a baseline that looks fine.** Every check but the guide-read
  check passed, the run counts and durations were unremarkable, and only the empty `docs.calls` array
  said the page had never been opened. The score was evidence about the model. #264
  **Fix.** Read `docs.calls` before reading the score. Empty means the run measured nothing about the
  page, whatever the checks say.
- **The `raw-results` artifact drops dotfiles, so a workspace read from it looks wrong.**
  `actions/upload-artifact` v4 excludes hidden files unless `include-hidden-files` is set, so the
  downloaded workspace carries no `.env`, no `.env.example`, and not even the `.gitignore` the seed
  shipped. Debugging a secrets eval from it suggested the agent had written no env file when the scorer
  had correctly found one. #285
  **Fix.** Trust the check notes over the artifact for anything dot-prefixed, and read the absence of a
  seeded dotfile as proof the artifact is filtered rather than that the agent deleted it.
- **The guide-read check was close to unpassable on the only experiment docs evals run.** Codex CLI
  0.138 round-trips `openPage` and `findInPage` through a snake_case enum with no such variants, so a
  page open arrives as an `other` action carrying no url, and the url-shape fallback left `hasContent`
  unset. Three runs that had plainly read the page all red. #285
  **Fix.** Treat an explicit `other` with a url-shaped query as a page read. `search` survives the trip
  intact, so `other` is evidence of a read rather than absence of evidence. Before blaming a docs eval's
  own check, replay the run's recorded tool calls through `buildDocsResult`; CI keeps them in the
  `raw-results` artifact even though the published results drop them.
- **Benign CLI chatter at the front of a note gets a real failure filed as infrastructure.**
  `supabase status` writes a `Stopped services` line naming every service the eval does not start, plus
  an upgrade notice. Both led the seed failure's note, and the `ERROR: relation ... does not exist`
  underneath was read as a symptom of the stopped services. A genuine missing-table failure went into
  the record as a lost run. #264
  **Fix.** Silence the status call's stderr, hoist `ERROR`, `FATAL`, `DETAIL` and `HINT` to the front of
  the message, and check which services the eval actually starts before reading `Stopped services` as a
  fault.

- **Removing the cue from the seed did not stop agents enabling the setting the page never mentions.** Three
  runs set `enable_confirmations = true` with the seed's `config.toml` showing a visible `false`. After the line
  was deleted and a second email needing two unmentioned settings was added (`password_changed` with `enabled`),
  three more runs still scored every check. All three searched the docs for `enable_confirmations` by name. The
  page lacks that key, so it came from the model or from a search result, and the transcripts can't say which.
  The checks fail the right fixtures, but a pass does not show the guide carried the run. #528
  **Fix.** None at the seed level. Ask for an unread arm before claiming the page carried the run.
- **Most baseline agents did not run the stack.** In the first baseline none started Supabase, signed up, or
  opened Mailpit. In the second, one signed up and read Mailpit and two only started the stack. The scorer's
  end-to-end checks passed either way, so the eval scores what an agent leaves and not whether it verified it.
  #528
- **An "unread" arm still reaches the page.** The prompt's reference line and its "rely on it" sentence were
  removed for three runs. Every agent still searched the docs through the MCP search tool, and the Email
  Templates page and the local customizing guide came back in every run. Two runs scored every check. One
  never turned confirmations on and failed the five sign-up email checks, which is the one thing the page
  and the customizing guide leave out. The other two searched `enable_confirmations` by name and found it in
  the testing guide. Taking the pointer away does not remove the page. #528
  **Fix.** To measure the page's contribution, an arm has to block the docs search tool, which the harness
  does not offer.

## Process

- **Strip deployment-url churn before diffing two previews.** Every internal link on a docs preview
  carries the deployment hash, so a rebuild rewrites dozens of lines that say nothing. Substitute the
  host out of both copies before comparing, or the real edit is buried. #257
- **A check list taken from the page saturates.** The first version of an eval built its checks from
  the page's own access control section, and all three baseline runs passed every check. One check
  from outside the page, a guest who had just made an account, red all three runs on the next refresh.
  #517
  **Fix.** Finish Phase 1 before writing checks, and diff the sources against the page.
- **Verify your own predictions.** A PR body predicted a check would fail an agent following the page.
  The reviewer found it passing locally and in CI and asked why. #212
- **An unmeasured rule in the prompt is a defect.** A reviewer found a prompt rule with no check and no
  README entry. #168
  **Fix.** Measure it or name it out of scope.
- **The harness can leak the answer.** A system-prompt addendum gave agents a head start on what they
  should have discovered. #108, #241
- **The scorer copied the guide's own AI prompt panel into `PROMPT.md`**, so the rules that spell out
  the answer were the prompt. #168
  **Fix.** The prompt is a product request. The page is the thing being tested.
