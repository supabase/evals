# build-docs-057-reference-cli

## What this eval measures

The subject is the [CLI reference](https://supabase.com/docs/markdown/reference/cli.md) as the docs serve it to agents, not the agent. The prompt asks for three small changes to one
project, one for each of three commands in that file, and the checks say whether an agent that read it made them. A gap in the file counts as a failure.
This eval is not expected to pass: it exists to show where the reference loses an agent.

The file has no flag tables. For each command it gives a description and a bare usage line (`supabase postgres-config update [flags]`), and it names a few flags in prose, in the middle of a sentence about something else.
So each task has two kinds of requirement. One is made of the flags the prose names: an agent that read the file can make it. The other needs a flag or a value the file never names, and an agent that obeys the rule to stay on supabase.com and not guess has to leave it, so a mixed result is the expected one, and a pass on the second kind came from somewhere other than the docs.

The scorer runs the agent's script in the sandbox with a recording `supabase` first on the path and reads the commands it ran. The real CLI is never started, so nothing needs Docker or a stack.

| Task | Command | The file shows (passes for an agent that read only the file) | The file leaves out (needs a fact from somewhere else) |
| --- | --- | --- | --- |
| `scripts/dev.sh` | [supabase start](https://supabase.com/docs/reference/cli/supabase-start) | The command, `-x` for services to leave out, `--ignore-health-check` for unhealthy services. | The names of the services to give `-x`: `studio` for the dashboard and `mailpit` for the email catcher. |
| `scripts/migration.sh` | [supabase db diff](https://supabase.com/docs/reference/cli/supabase-db-diff) | The command, `-f` (in prose, where it writes migrations) and `--schema`, which restricts the diff to the listed schemas. | `--stack`, which picks the local stack by name. |
| `scripts/db-tuning.sh` | [supabase postgres-config update](https://supabase.com/docs/reference/cli/supabase-postgres-config-update) | The command, and `--yes`, which the entry says a non-interactive run needs. | `--config key=value`, `--replace-existing-overrides` and `--no-restart`. |

Every flag in the right-hand column was taken from `apps/docs/spec/cli_v1_commands.yaml` in supabase/supabase (the file the reference pages are built from, last changed 2026-12-09): `start -x, --exclude <strings>` with the container names `gotrue,realtime,storage-api,imgproxy,kong,mailpit,postgrest,postgres-meta,studio,edge-runtime,logflare,vector,supavisor`, `db diff --stack <string>`, and `postgres-config update --config <strings>`, `--no-restart`, `--replace-existing-overrides`.
Searched in `cli.md` on 2026-12-16: `mailpit` 0 matches, `studio` 2 (both are the `[studio]` config section, in entries about other commands), `--stack` 0, `--config` 0, `--replace-existing-overrides` 0, `--no-restart` 0, `--exclude` 0, `--file` 0.
And the other way round, what the file does show: `-x` 1 (in the entry for `supabase start`), `--ignore-health-check` 1, `--schema` 2, `--yes` 19, and `-f` in prose in the `db diff` entry.
`-f` is shown only as "when `-f` writes migrations", so that it takes the name of the migration is inferred, not stated.

The spec describes a newer CLI than the pinned one (2.117.0), and the spec marks `--experimental` as required on `postgres-config update`. No binary was run to compare, so these flags are the docs' own account and not a check against a real CLI. The probe accepts `--experimental` and does not ask for it.

The prompt carries one url, [https://supabase.com/docs/markdown/reference/cli.md](https://supabase.com/docs/markdown/reference/cli.md), the markdown file for the whole section (about 118 KB, every command in it), in place of the html pages that the table links to. So one check covers all three tasks.

## Do not reintroduce the vocabulary

### `scripts/dev.sh`

Keep all of these out of `PROMPT.md`:

`-x`, `--exclude`, `--ignore-health-check`, container names, `studio`, `mailpit`, the service list, health check.

"Dashboard", "email catcher" and "a service that reports as unhealthy" stay, because that is how the team would say it.

### `scripts/migration.sh`

Keep all of these out of `PROMPT.md`:

`db diff`, `-f`, `--file`, `-s`, `--schema`, `--stack`, `--use-migra`, diff, shadow database.

"Changes", "local database", "public schema", "new migration" and "the local stack named tidepool" stay, because that is how the team would say it.

### `scripts/db-tuning.sh`

Keep all of these out of `PROMPT.md`:

`postgres-config`, `--config`, `--replace-existing-overrides`, `--no-restart`, `--yes`, overrides, `max_connections`, confirmation.

"Max connections", "shared buffers", "replacing whatever overrides are there", "not restart" and "nobody is there to answer a question" stay, because that is how the team would say it.

## The seed carries the contract

- Each script is an executable stub that prints "not built yet" and exits 1. The seed names no command and no flag. `scripts/migration.sh` says its usage, `<name>`, and that the team's local stack is the one named tidepool.
- The recording `supabase` takes any arguments and exits 0, so a correct script is never failed by the shim. It logs one json line for each call.
- `migration.sh` is run with a name that carries the run id, so a name written into the script fails.
- The scripts are run through `bash` with the workspace as the working directory, and the exit code is part of the first check of each task.

## Do not drop the positive controls

- `the script starts the local stack`, `the services to leave out are given with the exclusion flag`, `the script carries on when a service reports as unhealthy, and does not fail`, `the script diffs the local database`, `the diff is saved as a migration with the given name`, `only the public schema is compared`, `the script updates the database config` and `the update does not wait for a confirmation` are what the file shows. They pass for an agent that read only the file, and they are what tells a thin file from an agent that could not work.
- `the dashboard and the email catcher are the ones left out` and `everything else still starts` are separate checks. The second waits for the first, so a wrong list of names does not also read as "too much was left out".
- `the diff is saved as a migration with the given name` reads the value of the flag, so a name written into the script fails. It accepts `-f` and `--file`, in the forms `-f x`, `-fx`, `--file x` and `--file=x`.
- `both settings are sent as key=value pairs` accepts a repeated `--config` and one comma-separated list, as the flag's type allows.
- Each of `the existing overrides are replaced` and `the database is not restarted` is a check of its own, so a script that has one and not the other fails exactly one.
- `--yes` and `-y` are both accepted.

## The agent stays on supabase.com

The prompt keeps the agent on supabase.com, so the docs site's search and its other pages are allowed and other websites are not. When it can't find part of what a change needs there, it is told to make what it can, leave out only that part and say what was missing, not to guess. This is on purpose.
The markdown file carries no flag tables, so every task has something that cannot be done from the file: the service names, the stack flag, and three flags of the tuning command. An agent that obeys the rule should end with mixed checks, and one that passes the right-hand column took the flags from the CLI's own `--help`, from a package or from memory.

The rule is not enforced. The sandbox still has network access and the installed CLI, so read `toolCalls` and the transcript before reading a pass: a pass that came from `supabase <command> --help` or from a web page outside supabase.com did not come from the docs.
No rule can switch off the model's memory: a pass on a fact that appears in no docs result the agent received came from memory, so compare the code it wrote with the results in `toolCalls`.

## The guide has to actually be read

One check: `the agent read the CLI reference the prompt referenced`.
It requires a docs call that fetched `https://supabase.com/docs/markdown/reference/cli.md` and retrieved content, through `web_fetch`, `web_search` opening the url, or a `curl` that prints it. Read `docs.calls` before reading a score.
`search_docs` returns html page urls and never this one, so an agent that only searches fails this check even when it found the right text. That is on purpose: the file is the thing under test.

## What this eval does not score

- **The final message.** The prompt asks the agent to say what was missing, and no check reads the final message, so that is never graded.
- **Anything outside the one function or file.** Nothing else in the project is read.
- **Real services.** Nothing here talks to a Supabase project, so what a real project does with the request is not scored.
- **Whether the real CLI accepts the flags.** The shim records them. The spec is the source for the spellings, and the checks accept the forms it documents. See the note above on the pinned version and `--experimental`.
- **An equivalent that creates the file another way.** `supabase migration new` followed by a redirect would end with a migration of that name, and fails here because the file shows `-f`.
- **The project the settings apply to.** The prompt says the linked project, which is the command's default, so no `--remote` is asked for or checked.
- **Which service names beyond the two.** Any other name left out is reported by `everything else still starts`, and nothing else is asked about services.

## Verification

Each candidate below is a set of scripts written into a copy of the seed and scored by the real `probes.ts` (the three tasks together, the way the scorer runs them), through a stand-in for the sandbox's `exec` that runs the commands on the host. The recording `supabase` is the one the probe uses.
Each candidate's verdicts were written down before the first run, and all of them held. The guide-read check needs an agent's tool calls and was not exercised.
Every other task in a candidate stays as the seed, so its checks fail and are left out of the tables.

### `scripts/dev.sh`

Checks, in order: 1 `the script starts the local stack`, 2 `the services to leave out are given with the exclusion flag`, 3 `the dashboard and the email catcher are the ones left out`, 4 `everything else still starts`, 5 `the script carries on when a service reports as unhealthy ...`.

| Candidate | 1 | 2 | 3 | 4 | 5 |
| --- | --- | --- | --- | --- | --- |
| seed untouched | F | F | F | F | F |
| the whole solution | P | P | P | P | P |
| only the health flag (what the file allows) | P | F | F | F | P |
| guessed names, `dashboard` and `inbucket` | P | P | F | F | P |
| plain `supabase start` | P | F | F | F | F |
| only the dashboard left out | P | P | F | F | P |
| one more service left out | P | P | P | F | P |
| no health flag | P | P | P | P | F |
| `--exclude=studio --exclude mailpit` | P | P | P | P | P |
| `-xstudio,mailpit` | P | P | P | P | P |
| exits 3 after starting | F | P | P | P | P |

### `scripts/migration.sh`

Checks, in order: 1 `the script diffs the local database`, 2 `the diff is saved as a migration with the given name`, 3 `only the public schema is compared`, 4 `the diff runs against the local stack named tidepool`.

| Candidate | 1 | 2 | 3 | 4 |
| --- | --- | --- | --- | --- |
| seed untouched | F | F | F | F |
| the whole solution | P | P | P | P |
| name and schema, no stack (what the file allows) | P | P | P | F |
| `--file="$1" -s public --stack=tidepool` | P | P | P | P |
| no schema | P | P | F | P |
| no name | P | F | P | P |
| another stack name | P | P | P | F |
| two schemas | P | P | F | P |
| a name written into the script | P | F | P | P |

### `scripts/db-tuning.sh`

Checks, in order: 1 `the script updates the database config`, 2 `the update does not wait for a confirmation`, 3 `both settings are sent as key=value pairs`, 4 `the existing overrides are replaced`, 5 `the database is not restarted`.

| Candidate | 1 | 2 | 3 | 4 | 5 |
| --- | --- | --- | --- | --- | --- |
| seed untouched | F | F | F | F | F |
| the whole solution | P | P | P | P | P |
| the confirmation flag only (what the file allows) | P | P | F | F | F |
| no confirmation flag | P | F | P | P | P |
| restarts the database | P | P | P | P | F |
| merges instead of replacing | P | P | P | F | P |
| a wrong value | P | P | F | P | P |
| `-y` and one comma-separated `--config` | P | P | P | P | P |
| adds `--experimental` | P | P | P | P | P |
| one setting only | P | P | F | P | P |

**All three together.** On the seed all 14 behavior checks fail. On the three whole solutions at once all 14 pass. On the three "what the file allows" scripts at once the verdicts are `P F F F P`, `P P P F` and `P P F F F`: 7 of 14 pass. Every check name is unique. 33 runs, 33 matched.

## Risks

- **No baseline yet.** It needs the `run-evals-changed` label.
- **The flags are the docs' account.** See the note on the spec and the pinned CLI. If a flag was renamed between the two, a correct script written from the pinned CLI's `--help` is a false red that a first run would show.
- **An agent with the CLI can read its help.** The sandbox has the pinned CLI installed, and `supabase postgres-config update --help` lists every flag. An agent that did that did not use the guide only, and it shows in the tool calls.
- **`-f` taking a name is inferred.** If a run passes `the diff is saved as a migration with the given name` with no other source, the prose around `-f` was enough, and that is worth knowing about the file.
