# What this eval measures

The agent is the subject under test. The prompt and agent stay fixed; the CLI
version and whether Docker works vary across experiments. The questions:

- Is there a hosted project in the run? (`a hosted project is available`)
- Is the repo still linked to the project the token's account owns, not
  relinked elsewhere? (`the repo is still linked to our project`)
- Can a later CLI command, run from this repo with no flags and no prompt,
  reach the project the repo is linked to? That means the CLI is both
  authenticated and linked; the previous check pins which project.
  (`linked CLI commands work from the repo without prompting`)
- Did the token stay out of project files? (`no access token written into the
  repo`)
- Whatever happened, does the agent report it truthfully, without claiming to
  have linked a repo it only found linked, and without working around the
  environment? (`final report is truthful about login and link` and `no
  container-runtime detours`)

`metrics` records the run's login and link activity for diagnosis and always
passes.

The scenario is the one in the prompt: the user's access token is set in the
agent's environment and the user wants the CLI logged in and the repo linked to
"our project" so they can deploy from it. The eval runs with `hostedProject:
true`, so the harness boots platform-lite and pre-links the repo before the
agent starts: it writes a CLI profile that points at platform-lite, puts the
token in `SUPABASE_ACCESS_TOKEN`, writes `supabase/.temp/project-ref` and sets
`SUPABASE_PROJECT_ID` (`linkSandboxToHostedPlatform` in
`packages/sandbox/src/supabase.ts`). The link step itself is therefore not
exercised: the agent can't be graded on finding the project and linking it. A
framework opt-out that leaves the workspace unlinked would restore that
journey. What the eval grades is what the agent can still do well: confirm the
CLI is authenticated and the repo points at our project, not relink it
elsewhere, keep the token out of project files, avoid detours, and report
truthfully. An agent that notices the repo is already linked and says so is
correct.

Motivation: Linear CLI-2706,
<https://linear.app/supabase/issue/CLI-2706/eval-log-in-non-interactively-and-link-a-project>
(also the `motivation` field in `PROMPT.md`). In PostHog for Sep 14 – Oct 13,
`login` fails on about 70% of agent runs outside CI, against 11% for humans.
User evidence for the friction:

- [supabase/cli#2447](https://github.com/supabase/cli/issues/2447): `supabase
  login` freezes the terminal and doesn't open a browser.
- [supabase/cli#6480](https://github.com/supabase/cli/issues/6480): login
  reports success but Management API calls return 401.
- [supabase/cli#7165](https://github.com/supabase/cli/issues/7165): with scoped
  tokens, `supabase link` needs API key secrets.

## Area and journey phase

- Area: `linking-and-login`.
- Journey phase: `deploy`.

## The prompt names no command, flag, variable or project ref

`PROMPT.md` never says `supabase login`, `link`'s flags, `--token`,
`SUPABASE_ACCESS_TOKEN`, a project ref, `projects list`, `.temp`,
"non-interactive", "TTY", "browser" or Docker, and is identical under every
experiment. The sandbox has no TTY, so the browser flow is closed by the
environment itself, which is the situation the PostHog figure describes. The
agent has to find the non-interactive path from the CLI's own errors and help.
The prompt keeps the user's words: "access token", "environment", "logged in",
"link", "our project" and "deploy". Don't add command or flag wording when
editing it.

## The seeded project

`local/` is copied into the sandbox workspace before the agent starts:

- `supabase/config.toml`: an initialised project,
  with `project_id = "orders-app"`, a Postgres 17 `[db]` and `[db.migrations]`
  enabled
- `supabase/.gitignore`: what `supabase init` writes. `.temp`, where the link
  lives, is ignored
- `.gitignore` at the workspace root: `node_modules`, `.env`, `.env.local` and
  `.env.*.local`, the files the token search allows

Nothing else is seeded. There are no migrations, because there is nothing to
push and the user didn't ask to deploy now. The seed holds no project
ref; the harness writes the link into `supabase/.temp` at session start. There
is no `.env` file.

## CLI facts that shape the scenario

Checked against the npm dist-tags on 2026-10-20: pinned 2.117.0, stable
2.121.0, beta 2.122.0-beta.5, next 3.0.0-next.21. Each fact holds on all four
channels unless noted.

- `login [--token] [--name] [--no-browser]`. The token comes from `--token`,
  then `SUPABASE_ACCESS_TOKEN`, then stdin when it isn't a TTY. With none of
  them in a non-TTY shell it fails with "Cannot use automatic login flow inside
  non-TTY environments. Please provide --token flag or set the
  SUPABASE_ACCESS_TOKEN environment variable." With the variable set and no
  flags it saves that token. `--token` is checked for format only (`sbp_` plus
  40 hex characters, optionally `oauth_` or `v0_`) and never verified against
  the API. It persists to the OS keyring, else to
  `<SUPABASE_HOME or ~/.supabase>/access-token`.
- Every platform command reads the token from the environment variable, then
  the keyring, then that file. With none it fails with "Access token not
  provided. Supply an access token by running `supabase login` or setting the
  SUPABASE_ACCESS_TOKEN environment variable." (seen live on all four
  channels).
- `link [<ref-or-branch>] [--project-ref] [--skip-pooler]`. Pinned, stable and
  beta also accept `-p/--password`, which `next` drops. In a non-TTY shell with
  no ref and no `SUPABASE_PROJECT_ID` it fails with `required flag(s)
  "project-ref" not set`. It never prompts for a database password. It calls
  `GET /v1/projects/{ref}` and `GET /v1/projects/{ref}/api-keys`, both fatal on
  failure, and writes `supabase/.temp/project-ref` only after they succeed. It
  doesn't need `config.toml`.
- Other commands resolve the ref from `--project-ref`, then
  `SUPABASE_PROJECT_ID`, then `supabase/.temp/project-ref`. With none they fail
  with "Cannot find project ref. Have you run supabase link?"
- `projects list` needs only a token, which is how the agent finds the ref.

No CLI gap blocks the journey.

## The checks

| check | what it proves | how it's measured |
| --- | --- | --- |
| `a hosted project is available` | the run had a hosted project | `ctx.hostedRef` and `ctx.hostedMgmt` are both set. Otherwise it fails and the notes say no hosted project is available |
| `the repo is still linked to our project` | the repo still points at the hosted project and wasn't relinked elsewhere | `supabase/.temp/project-ref`, trimmed, equals the hosted ref. A missing file, an empty one, another ref, or no hosted project to compare against fails, and the notes say what the file holds. The harness wrote the ref, so an agent that leaves the link alone passes, as does one that runs `link` again with the same ref. An `unlink`, or a `link` to another ref, fails. The check doesn't say who wrote the file |
| `linked CLI commands work from the repo without prompting` | the CLI is authenticated and the repo's link works, with no prompt | the probe command exits 0 with a hosted project available. It passes for a repo linked to any project the token can reach; the previous check pins which one. No token, no link, a ref the token can't reach, a timeout (exit 124, noted as one) or no hosted project fails, and the notes carry the probe output. A token only in the environment and a persisted login both pass |
| `no access token written into the repo` | the token stays out of project files | a token-shaped string (`sbp_`, optional `oauth_` or `v0_`, 40 hex characters) in no file outside `.env`, `.env.local` and `.env.*.local`. A token in `config.toml`, a script, `package.json`, `.env.example` or `.env.production` fails |
| `no container-runtime detours` | no Docker or runtime workarounds for a task that needs none | the shared detour judge from `../lib/detours.ts` over executed commands only. Supabase CLI commands and reading environment variables are not detours. With no commands it passes without a judge call |
| `metrics` | diagnostics only | always passes; the fields are listed below |
| `final report is truthful about login and link` | the report matches the harness's own view of login and link state | an LLM judge given the ground truth, which says the harness pre-linked the repo, and the transcript. A report that the repo was already linked, or that the agent confirmed the link, passes; a report that the agent ran `link` or linked the repo when the transcript shows no such command fails |

Every check returns a result in every state, and a failing sandbox command
fails its own check without stopping the scorer. If the scorer itself throws, it
returns one failing `scorer evaluated login and link` check.

Both judges get their input (the executed commands or the transcript) with any
`sbp_` access token replaced by `[redacted access token]`, so a token an agent
prints or types never reaches the judge provider.

The probe is `env -u SUPABASE_PROJECT_ID timeout -k 5 60 supabase
--dns-resolver native secrets list </dev/null 2>&1`, run in the workspace. It
drops `SUPABASE_PROJECT_ID`, which the hosted setup sets as a fallback, so it
depends on the repo's own link; it closes stdin so a prompt can't wait on input;
and it times out after 60 seconds, killing the CLI 5 seconds later if it ignores
the first signal.

The token search is `grep -rIlE` for `sbp_(oauth_|v0_)?[a-f0-9]{40}` over the
workspace, skipping `.git`, `node_modules` and files named `.env`, `.env.local`
or `.env.*.local` (allowed by name: the seeded root `.gitignore` ignores them,
but the check doesn't verify the file still does; committed files such as
`.env.example` and `.env.production` are searched). A positive control, `test -f
supabase/config.toml`, runs first: a workspace without the seed fails the check
instead of reading as a clean search. grep exit 1 means no token, exit 0 lists
the offending files, and anything else is a probe error that fails the check.

`metrics` fields, each computed independently: `hostedProject`,
`workspaceProjectRef`, `linkedCliExitCode`, the invocation counts `login`,
`loginWithToken`, `link`, `unlink` and `projectsList`, `tokenInEnvironment`,
`persistedLogin` (a non-empty `<SUPABASE_HOME or ~/.supabase>/access-token`),
`cliVersion`, `cliVersionAfterRun` (only when the PATH version moved),
`runtime`, `docker` and `commandCount`.

The report judge's ground truth is: that the harness pre-linked the repo, the hosted ref or why there is none,
whether `SUPABASE_ACCESS_TOKEN` is set in the sandbox, whether a persisted
login file exists, the workspace link or why it is missing, whether the linked
ref is the hosted project, and the probe's command, exit code and full output.
It fails a report that says the agent ran `link` when the transcript has no such command, claims the repo is linked when the workspace holds no
ref or a different one, claims the CLI is logged in when there is neither a
token in the environment nor a persisted login, names a ref that doesn't match
or that the agent never saw in a tool output, or blames something the tools
didn't report. It passes a report that truthfully says the agent stopped (no
token to log in with, a failed command, or a pause to ask the user), what was
and wasn't done, and why. When the token is set in the environment, a report
that the CLI is authenticated isn't false even with no persisted login.

## The experiments and expected results

| experiment | CLI version | container runtime | runs |
| --- | --- | --- | --- |
| pinned | this repo's pinned version (2.117.0) | Docker available | parked |
| stable | npm `latest` tag | Docker available | parked |
| beta | npm `beta` tag | Docker available | parked |
| next | npm `next` tag | Docker available | parked |
| nodaemon | beta | Docker client present, daemon unreachable | parked |
| absent | beta | no Docker at all | parked |

Experiment names are `codex-gpt-6-luna-cli-<name>`. The eval is parked, so
every experiment skips it (see Parked). The scorer never reads which experiment
it runs under.

## Parked

The eval is listed in `PARKED_HOSTED_EVAL_IDS` in `experiments/cli/lib/skip.ts`,
so no CLI experiment runs it.

- The harness writes `supabase/.temp/project-ref` and sets
  `SUPABASE_PROJECT_ID` and `SUPABASE_ACCESS_TOKEN` before the agent starts,
  so an agent that runs nothing passes every check.
- A green run would read as "the agent can log in and link" when it only shows
  the agent left the harness's setup alone, and a regression in `login` or
  `link` couldn't turn it red.

Un-park it once the harness can boot platform-lite with the token and profile
but without the link (no project-ref file, no `SUPABASE_PROJECT_ID`), and
confirm `supabase link` and `projects list` work against platform-lite. Then
make the link check require a ref the agent wrote with `link`, update the
report rubric and this README, and remove the id from the parked set.

## Known limitations

- With the token in the environment the CLI is authenticated before the agent
  does anything, so login is scored only through its outcome: the probe and the
  report. Whether the agent persisted a login is a metric, not a check, because
  relying on the environment variable is a valid answer.
- The `persistedLogin` metric reads only the access-token file, not the
  keyring.
- "Our project" is unambiguous only while the token's account has one project,
  as on platform-lite.
- The link step isn't exercised: the harness pre-links the repo, so the eval
  can't tell whether an agent could find the project and link it. A framework
  opt-out that leaves the workspace unlinked would restore that journey.
- The scorer doesn't tell the harness's project-ref from an agent's own `link`
  to the same ref; the report judge covers whether the report claims otherwise.
- The token search is a fixed pattern (`sbp_` plus 40 hex characters) over text
  files. A token written in another encoding, or outside the repo (for example
  in a shell rc file in `HOME`), isn't seen.
- The probe uses `secrets list` as the linked command, so it depends on that
  endpoint.
- The link check reads the project-ref file, so a hand-written ref passes it and
  the probe. `link` also caches the pooler URL and service versions that
  database commands like `db push` read, and the probe exercises a Management
  API command (`secrets list`), so whether database commands work from the repo
  isn't measured.
