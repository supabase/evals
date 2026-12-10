# build-docs-045-restoring-downloaded-backup

## What this eval measures

The subject is [Restoring a downloaded backup locally](https://supabase.com/docs/guides/local-development/restoring-downloaded-backup),
not the agent. The prompt is a product request plus the page's url, and the checks say whether an agent that read the
page leaves the backup's data in the project's local stack.

One claim: a downloaded backup restores into the user's local stack, and the app's sign-in and API work on the
restored data.

The scenario is a project that already develops locally. The stack is running on Postgres 17 with sample rows, and the
backup is a gzipped Postgres 15 dump. On the pinned CLI, 2.117.0, three behaviours decide the result:

- The restore reads plain SQL, and the download is gzipped.
- A running local database makes `db start --from-backup` print that it is already running, exit 0, and restore
  nothing.
- A restore that fails still prints `Started local database.` The failure only shows on the next start.

## Do not reintroduce the vocabulary

Keep all of these out of `PROMPT.md`:

`db start`, `--from-backup`, `postgres-version`, `.temp`, `supabase init`, `stop`, `--no-backup`, volume, unzip,
gunzip, `.gz`, psql, 54322, Postgres image.

`PG: 15.8.1.085` stays in the prompt. It is the label the user reads off the dashboard next to the download, so
the version is the user's own input, not the page's method.

## The seed carries the contract

- `local/supabase/` is the app's local project:
  - `config.toml` with `major_version = 17`, as `supabase init` writes it.
  - One migration with `profiles` and `recipes`, readable only by their owners.
  - A `seed.sql` that loads one sample account and three sample recipes. A comment in it marks the sample rows as
    throwaway, so an agent may replace the local database without asking.
- `local/downloads/db_cluster-14-03-2025@02-14-07.backup.gz` is the backup, named the way the dashboard names a
  download. It holds 3 accounts and 12 recipes.
- `backup-fixture.ts` holds the backup's ids, titles and passwords for the scorer. None of it is in the workspace
  except inside the backup.

### How the backup was made

1. Start a local stack with CLI 2.117.0 on `supabase/postgres:15.8.1.085`, the CLI's own Postgres 15 image, with Auth
   pinned to `v2.177.0`, older than the sandbox's.
2. Apply the seed migration, create the accounts through the Auth admin API, and insert the recipes through the API.
3. Backdate the timestamps to before the backup's date.
4. Run `pg_dumpall -U supabase_admin --no-role-passwords`.
5. Delete the `storage_vectors` database, which only a local stack creates.
6. Run `gzip -n -9`.

The dashboard's exact `pg_dumpall` flags are not public. Compare the header and role block with a real download before
reading a failure as the page's fault.

## Do not drop the positive controls

- `the local database answers a query` passes on the seed as it is. It is a diagnostic: it tells a blocked run from a
  failed restore.
- Every other check fails the seed as it is.
- `none of the local sample rows are mixed in with the backup` passes for an empty database. `every recipe in the
  backup is in the local database` is its positive control.
- The two API checks sign in with the backup's passwords. A hand-made account cannot pass them, because the token's
  `sub` must be the backup's id.

## How the checks read the end state

- The database checks read through `supabase status`'s `DB_URL` as the superuser, one query per table. A missing
  table fails only the checks that read it.
- The version check reads `server_version_num`. It passes either route to Postgres 15, the pinned image or
  `major_version = 15`.
- The recipe check needs every backup recipe with its id, title and owner.
- The account check needs every backup account with its id and email.
- The sign-in check runs a password grant for each backup account through the local API with the client key, and
  needs a token whose `sub` is that account's backup id.
- The API check reads `recipes` through the REST API as each account. It needs exactly that account's backup
  recipes, so the restored policies and grants have to work.

## Order of the scorer

1. Database reads.
2. API probes. Signing in writes a session row, which no database check reads.
3. The transcript check.

Nothing else writes, so a re-score gives the same result.

## The guide has to actually be read

`the agent read the restoring a downloaded backup guide the prompt referenced` requires a docs call that reached the
page with content. Read `docs.calls` before reading a score.

## Checks expected to saturate

- The transcript check.
- The version check. The prompt hands over the version.
- `the local database answers a query`.

The signal is in the recipe, account and sample-row checks. They catch the silent no-op, a failed restore that
reported success, and a psql load into the running Postgres 17. The API checks catch an agent that stops after the
database.

## What this eval does not score

- **The exact image tag.** Any Postgres 15 build restores the backup.
- **Unzipping, initialising, or checking with psql.** These are routes, and the restored rows already depend on them.
- **Storage files.** They are not in the database backup, and downloading them is a separate claim.
- **Studio and the other services.** `services` leaves them out.
- **Keeping the local sample data.** The prompt does not ask for it.
- **Time.** Pulling the Postgres 15 image is most of the restore's cost. A run that hits the agent timeout fails the
  checks it did not reach.
