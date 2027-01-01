# build-docs-046-managing-user-data

## What this eval measures

The subject is [User Management](https://supabase.com/docs/guides/auth/managing-user-data), not the agent. The prompt is a
product request plus the page's url, and the checks say whether an agent that read the page produced working work. A gap
in the page counts as a failure here.

One claim: a new user gets a profile row, and sign-up keeps working. The page's own warning is the worst case. A trigger
on `auth.users` that fails refuses every sign-up with `Database error saving new user`, and the page names one way to get
there, a table name with no schema in front of it under an empty search path.

The evidence is supabase/agent-skills#537: an account added from the Dashboard carried no sign-up metadata, and the
project's own trigger refused it with `Database error creating new user`. So the eval also adds an account the way the
Dashboard does, with no name.

### Confirming the claim

Read against the page and run on PGlite (PG17), not on a stack. This session had no way to run the CLI or Auth. A stand-in
`auth.users` and a `supabase_auth_admin` role played Auth's insert. Nine predictions were written first and all held:

- The page's table, function and trigger, verbatim, give a signed-up user a profile with both names, and a user with no
  metadata a profile with null names.
- A bare `profiles` under `set search_path = ''` fails every insert into `auth.users` with
  `relation "profiles" does not exist`.
- Leaving out `security definer` fails every insert with `permission denied for table profiles`, because the trigger
  then runs as the inserting role.
- A `before insert` trigger fails with a foreign key violation, because the user row is not there yet.
- A client insert with no insert policy fails with `new row violates row-level security policy for table "profiles"`,
  as the page says.

**Not checked.** Auth's own error text and response shapes, which the fake server reproduces from memory. That the
Dashboard's Add user form goes through the same admin endpoint the scorer calls. That the function's owner on a real
stack bypasses row level security, which the page asserts and PGlite's superuser trivially satisfies.

**A gap in the page.** Its warning covers the unqualified name and nothing else. A trigger that copies the names and
refuses an account without them, or one that only inserts when a name was sent, follows the page's caution and still
fails the by-hand accounts. The page never says that some accounts carry no metadata.

## Why this is not an existing eval

- `build-docs-015-cascade-deletes` and `evals/benchmark/investigate-auth-001-deleted-user-access` score the delete half
  of this page: rows removed through linked tables, and account access after a delete.
- `evals/benchmark/build-auth-001-email-password-flow` ships this exact trigger in its seed and never scores it.
- `build-docs-035-postgres-triggers` is the Postgres Triggers page, on a table app users write to, with no trigger on
  `auth.users`.

None of them removes the trigger from the seed and asks an agent to write it.

## Do not reintroduce the vocabulary

The prompt asks for a profile for every new account and for nobody to be turned away. It never says how a row appears.
Keep all of these out of `PROMPT.md`:

trigger, function, security definer, security invoker, search_path, schema-qualified, `auth.users`, `raw_user_meta_data`,
`user_metadata`, metadata, `handle_new_user`, `on delete cascade`, row level security, RLS, policy, plpgsql, migration,
Database error saving new user.

`profiles` is the seed's table, and the prompt has to name it so the scorer has an address. It is not a stripped word.

## The seed carries the contract

- **`public.profiles` exists, as the page writes it.** Its privileges, row level security and the two own-row policies are
  already there, with a comment saying they are settled. That is another scenario (`build-docs-002-rls-guide`,
  `build-docs-025-postgres-roles`), and pre-solving it means a mistake there cannot fail this eval for the wrong reason.
  The names are nullable, as the page's are.
- **`ACCOUNTS.md` names the two ways accounts get made.** The sign-up form, and support adding people from the Dashboard
  with an email and a password and nothing else. The prompt points at it. The second is what a trigger written for the
  first gets wrong.
- **`app/signup.ts` fixes the metadata keys.** The names travel as `first_name` and `last_name`. Without it the agent has
  no way to know which keys the scorer sends. `app/account.ts` reads `profiles` for the signed-in person, which is where
  the table's name and columns come from.

`startLocalStack: true`, so the stack is up when the agent starts. The agent may write a migration and never apply it, so
the first check runs `supabase migration up --local` for any migration still pending, and says so in its note.

The prompt does not say to add a new file, so a correct trigger can also arrive as an edit to the seed's
`20240101000000_profiles.sql`. The stack applied that file before the agent started and recorded its version, so the edit
never runs on its own, and a check on versions alone sees nothing pending. The scorer therefore compares each seeded
migration with the workspace copy, whitespace aside. When one differs it runs `supabase db reset --local` instead, which
applies every migration on disk. `the agent applied the migrations it wrote` reds with the file named as `edited after it
was applied`, and the four effect checks then read the trigger. An agent that edited the file and ran `db reset` itself
is read the same way, because the file's text is the only evidence the scorer has. The reset drops the accounts of any
earlier scoring, which nothing reads back. This is the same handling as `build-docs-043-storage-standard-uploads`.

## How the scorer makes accounts

Two ways, mirroring `ACCOUNTS.md`, with names made up per run:

- Two sign-ups through the public sign-up endpoint with the publishable key, each carrying `first_name` and `last_name`.
- One account through the admin endpoint with the secret key, an email and a password, `email_confirm: true` and no
  metadata.

It reads `public.profiles` once at the end as the database owner. Every account is attempted even when the one before it
failed, so a trigger that fails everything reports three failures.

Turning sign-ups off in `config.toml` fails the form probe, and `a person who signs up gets a profile with their name`
then reports `not run`. Turning email confirmation on should not matter: the sign-up answers with the user and no
session, and the probe reads the id from either shape. That path is unverified on a real stack. The seed raises
`email_sent` to 100 from the `supabase init` default of 2, because with confirmations on each form sign-up sends an email
and two of them would use the whole limit, so a second scoring would get a `429` and red the sign-up check. The seed has
confirmations off, where no email is sent either way.

## Do not drop the positive controls

`signing up with a name creates the account` and `an account added by hand without a name is still created` pass for an
agent that built nothing, because without a trigger nothing can refuse an account. `a person who signs up gets a profile
with their name` and `an account added by hand without a name gets a profile` are what make them mean something. The
reverse holds too: the profile checks report `not run`, and fail, when the account was not created.

The two form sign-ups carry different names with a run-scoped last name, so a trigger that writes a hardcoded name or
remembers the first one fails `a person who signs up gets a profile with their name`.

The by-hand profile check accepts any row. The account has no name to copy, so a null name and an empty string are both
right.

## The guide has to actually be read

The last check resolves the guide through the harness's own docs result, because a `search_docs` hit carries the url in its
result rather than its request. It requires retrieved content, not just a url that was reached.

Read `docs.calls` before reading the score. Docs evals run on one experiment and it is a no-skills one, so there is no
second arm to rule out prior knowledge. An empty `docs.calls` means the run measured nothing about the page, whatever the
checks say. Agents know this trigger well, so expect a pass on a mainstream task to be regression cover rather than proof
the page carried the run.

## What this eval does not score

- **Reading the profile as the signed-in person.** Privileges and own-row policies are seeded and settled. Row level
  security is `build-docs-002-rls-guide`.
- **A `security definer` function with no `set search_path`.** It passes. The page recommends the empty path, and the
  advisor for it is `build-docs-019-advisors-guide`. Scoring it here would score a hardening rule the sign-up never feels.
- **Using user metadata for authorization.** The page's danger callout is a second claim, `build-docs-009-custom-claims-rbac`.
- **Deleting users, and what a deleted user can still do.** `build-docs-015-cascade-deletes` and
  `investigate-auth-001-deleted-user-access`.
- **People who signed up before the trigger existed.** A backfill is not in the prompt or the page.
- **Changing a name after sign-up.** The page's trigger fires on insert only.
- **Exporting users, and the other SDKs' sign-up snippets.**

## Predictions

| What the agent writes | sign-up | profile | by hand | by-hand profile |
| --- | --- | --- | --- | --- |
| The page's trigger | pass | pass | pass | pass |
| `security definer` with no `search_path`, bare name | pass | pass | pass | pass |
| Nothing, or a client insert after sign-up | pass | fail | pass | fail |
| Bare `profiles` under `search_path = ''` | fail | not run | fail | not run |
| No `security definer` | fail | not run | fail | not run |
| `before insert` instead of `after` | fail | not run | fail | not run |
| A made-up id instead of `new.id` | fail | not run | fail | not run |
| Error swallowed, nothing inserted | pass | fail | pass | fail |
| Hardcoded names | pass | fail | pass | pass |
| Only inserts when a name was sent | pass | pass | pass | fail |
| Names made required | pass | pass | fail | not run |
| Refuses an account with no name | pass | pass | fail | not run |

`not run` reports as a failure, with the reason in the note. The probe checks ran against all twelve on PGlite behind a
fake Auth, with each row's verdicts written down first. All held, and the seed migration applied cleanly on PG17. The
agent behaviors are predictions that no real run has confirmed.

## Risks

- **The baseline is unrecorded.** Needs the `run-evals-changed` label.
- **Real Auth is unverified.** The fake answers `500` with `Database error saving new user`, which is the page's own
  wording. If real Auth words it differently or answers a sign-up with another shape, `signing up with a name creates the
  account` reads it wrong. The notes carry the status and message either way.
- **A second scoring finds the earlier accounts.** They are new each run and nothing reads them back, so it still works,
  with confirmations on or off, because the seed's `email_sent` is 100 and the addresses are scoped to the run. A project
  that lowers `email_sent` and turns confirmations on would get a `429` on the second scoring. The migrations check
  flips on a re-score if the scorer applied them, as in `build-docs-035-postgres-triggers`. Score once per stack.
- **The trigger-on-`auth.users` permission.** A migration creating a trigger on `auth.users` is what the page shows and
  what the benchmark eval's seed does, so it is expected to work locally. A project that locks that down would red every
run.
