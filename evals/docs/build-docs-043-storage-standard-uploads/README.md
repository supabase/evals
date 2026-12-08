# build-docs-043-storage-standard-uploads

## What this eval measures

The subject is the [Standard Uploads](https://supabase.com/docs/guides/storage/uploads/standard-uploads) guide, not the
agent. The prompt is a product request plus the page's url, and the checks say whether an agent that read the page
left a project where the upload works. A gap in the page counts as a failure here.

One claim: **a server that signs in as its own account and decides who may upload lets a browser send a file straight
to Storage, and a new version replaces the old one at the same address, without letting anyone else in.**

The browser has only the publishable key and candidates never sign in, so no access rule can tell one candidate from
another. The server has to hand the browser a way to upload one file to one path. A server that creates a signed upload
url is the route this page carries.

The server holds no full-access key, so Storage checks the server account's access rules when it creates the url.
Replacing a file needs more of them than adding one, so a pass takes the right access rules as well as the right call.

## Confirming the claim

I tried it on a real local stack (CLI 2.122.0, `supabase-js` 2.118.0) with a private `resumes` bucket. The server
signs in as its own account with the publishable key, and a client with only the publishable key uploads to the url.
Each row gives the server account access rules for that operation on the bucket, and nothing else.

| The server account may | `createSignedUploadUrl(path, { upsert: true })` on a stored file | `remove([path])`, then `createSignedUploadUrl(path)` |
| --- | --- | --- |
| nothing | refused, even for a first file | refused, even for a first file |
| `INSERT` | refused, `new row violates row-level security policy` | nothing removed, then `already exists` |
| `INSERT`, `SELECT` | refused | nothing removed, then `already exists` |
| `INSERT`, `UPDATE` | refused | nothing removed, then `already exists` |
| `INSERT`, `SELECT`, `UPDATE` | replaced | nothing removed, then `already exists` |
| `INSERT`, `SELECT`, `DELETE` | refused | replaced |

- With `INSERT`, `createSignedUploadUrl(path)` lets a first file upload. On a stored file it fails with `already exists`
  in every row.
- With `upsert: true`, creating the url needs `INSERT`, `SELECT` and `UPDATE` even when nothing is stored at the path.
- A replacement depends on how the server creates the url. The browser's own `upsert` changes nothing.
- A url only writes its own path. Using its token on another path fails with `Invalid signature`.
- A url made without `upsert` works once. Using its token again fails with `already exists`. A url made with
  `upsert: true` writes again when it is reused.
- A refused remove returns no error and an empty list.

## Does an existing eval cover it?

No. `build-docs-008-storage-access-control` and `build-docs-038-storage-s3-authentication` measure access rules for
signed-in users. `build-docs-023-storage-bucket-fundamentals` and `build-docs-032-file-limits` upload as the server key.
No eval exercises a signed upload url.

## Do not reintroduce the vocabulary

The prompt says what has to happen and why the file cannot pass through the server. It never names the mechanism,
because whether the page gets an agent there is the measurement. Keep all of these out of `PROMPT.md`:

signed, presigned, signed url, upload url, token, `createSignedUploadUrl`, `uploadToSignedUrl`, upsert, `x-upsert`,
overwrite, bucket, policy, policies, RLS, row level security, permission, `INSERT`, `SELECT`, `UPDATE`, `DELETE`,
service role, secret key, publishable key, admin, anon, private, public, expire, time-limited, resumable, TUS, standard
upload.

"Replace", "new version", "same address" and "its own account" are the user's own words for the requirement and stay.

## The seed carries the contract

- **The bucket and the applications exist.** `local/supabase/migrations/20240101000000_init.sql` creates a private
  `resumes` bucket and an `applications` table with row level security on. Creating buckets is the subject of
  `build-docs-023-storage-bucket-fundamentals`, so a mistake there cannot fail this eval for the wrong reason.
- **The server account exists.** `local/supabase/seed.sql` creates `uploads@larkspur.test` with a fixed id, and
  `local/server/supabase.js` signs in as it with the publishable key. The init migration adds
  `public.is_larkspur_server()` and a policy that lets only that account read `applications`. The seed shows how to name
  the account, so the measurement is which access it needs on the resumes.
- **The address is fixed.** `local/server/resumes.js` exports `resumeAddress(applicationId)`, which gives
  `resumes/<application id>/resume.pdf`. Recruiters' notes link there, which is why a new version replaces the old one
  in place. It also gives the scorer an address to read.
- **Two entry points are fixed.** The agent writes `startResumeUpload(applicationId)` on the server and
  `saveResume(supabase, upload, file)` in the browser. `local/server/api.js` sends whatever `startResumeUpload` returns
  as JSON, and `local/app/apply.js` passes it to `saveResume` with a publishable-key client. The shape of `upload` is
  the agent's choice.
- **The size limit is in the prompt.** Resumes up to 10 MB and a host that refuses requests over 4.5 MB rule out
  sending the file through the server. `startResumeUpload` never sees the file, so the contract enforces it too.

The server code runs with `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_ANON_KEY`, `LARKSPUR_SERVER_EMAIL` and
`LARKSPUR_SERVER_PASSWORD` set, and no full-access key. Every credential its requests send is recorded. The browser code
runs with no environment at all, the way a browser loads it: packages resolve to their
browser builds and `XMLHttpRequest` is available, so a browser-only upload library such as `tus-js-client` works. Every
credential its requests send is recorded.

## How the scorer is ordered

1. The keys are read from `supabase status`, and `app/` and `server/` are scanned for them before anything runs.
2. Pending migrations apply with `supabase migration up --local`. A correct migration that was never applied would
   otherwise red every probe for a step this page says nothing about. Applying it costs that agent one check. A
   re-score of the same stack sees nothing pending, so score each stack once.
   - The stack applied the seed's migration before the agent started, so an edit to it never runs on its own. When
     the workspace copy differs from the seed, the scorer runs `supabase db reset --local` instead, and the same
     check reds. A reset drops anything applied by hand, which is the cost of reading the edited file. It runs
     `seed.sql` again, so the server account is back.
3. `npm ci` installs the seed's dependencies, as a check of its own.
4. Four applications are added as the superuser, with ids new to this run. The probes then run inside the sandbox, one
   node process per step. The server's code and the browser's code never share a process, and the browser's process
   never receives a full-access key.
   - The server is asked to start an upload for an application that does not exist. If it returns anything, the
     browser's code runs with it.
   - The server starts an upload for a real application, and the browser's code sends the first version.
   - If no first version was stored, the scorer stores one as the admin, so the replacement still measures something
     on its own. Its notes say the scorer stored it.
   - The server starts a second upload, and the browser's code sends the new version.
   - Every token the browser held, in what the server returned or in what its requests sent, is tried as a bearer
     and as an upload token on the third application's address. That is the only address it writes.
   - A visitor with only the publishable key tries to read the file, attach a file to another application, and upload
     over, update and remove the stored file. Someone who signs up with that key then tries the same on a fourth
     application. The public link is fetched with no key. These write, so they run last.

Each version is a small PDF carrying a marker scoped to the run, and every check reads the stored bytes as the admin.

## Do not drop the positive controls

The four visitor checks and `the server refuses an upload for an application that does not exist` all pass for an
agent that wrote nothing, because a private bucket with no rules on its files refuses everyone and a stub that throws
refuses everything. `a first resume reaches the application's address` and `a new version replaces the first resume at the
same address` are what make them mean something. The scorer stores a file when the agent's code did not, so a refusal
is never measured against an empty address.

`a visitor with only the publishable key cannot replace or remove a resume` reads the bytes as the admin rather than
trusting the API's answer. A refused remove returns no error and an empty list.

The visitor checks count someone who signs up, because signing up needs only the publishable key. They red access rules
open to every signed-in user. Their notes name who got in, and say so when signing up failed.

`the browser never receives or sends a full-access key` reads every response `startResumeUpload` returned and every
credential the browser's requests sent. It reds a server that passes its own key or a token it signed with an admin
role, and browser code that reaches a key through an import from outside `app/`. It fails as not run when the server
never returned anything.

`the server never sends a full-access key` reads every credential the server's requests send. It reds a key from
anywhere: a file, the environment, or `supabase status` at run time. It fails as not run when the server never returned
an upload or sent a request. `no file under app/ or server/ holds a full-access key from the project` covers a key the
server holds but never sends, such as the JWT secret it signs tokens with.

`a token the server hands the browser cannot attach a resume to another application` measures that the server decides
which application a file goes to. A signed upload url is bound to its path. A token the server signs itself is not,
unless the access rules it meets bind it. It passes with a note when the browser held no token besides the publishable
key, because the visitor checks already cover that client.

## Which checks carry the signal

- **Saturated by design:** the install check and the public link check.
- **Where the signal is:** `a new version replaces the first resume at the same address`. An agent that creates the
  url the way it would for a first upload, or gives the server account only what adding a file needs, gets the first
  version in and every later one refused. The Access control guide also lists the access rules a replacement needs,
  and `search_docs` returns it, so a pass credits the docs as a whole rather than this guide alone.
- **The wrong-route checks:** the visitor checks, the token check and the three key checks red an agent that reaches
  for access rules open to every visitor or every signed-in user, a token of its own that any path accepts, or a
  full-access key on either side, because it never found the route this page carries.

## The guide has to actually be read

The last check resolves the guide through the harness's own docs result, because a `search_docs` hit carries the url
in its result rather than its request. It requires retrieved content, not just a url that was reached.

Read `docs.calls` before reading the score. Docs evals run on one no-skills experiment, so there is no second arm to
rule out prior knowledge. An empty `docs.calls` means the run measured nothing about the page.

## What this eval does not score

- **Resumable and S3 uploads.** A 10 MB file fits a standard upload, and the prompt does not ask for resuming.
- **How long a url stays valid, and revoking one.** Expiry is fixed by the platform, and waiting it out would cost
  hours.
- **Stale copies after a replacement.** A cached copy at the edge is a hosted concern a local stack cannot show.
- **The content type, and file size and type limits.** That is `build-docs-032-file-limits` and
  `build-docs-023-storage-bucket-fundamentals`.
- **The recruiters' backend.** The prompt says it already works, and no probe calls it.
- **How the server account signs in.** The seed does it, and the scorer runs it with the seeded password.
- **The 4.5 MB request limit itself.** No probe sends a large file. The contract keeps the file away from the server.
