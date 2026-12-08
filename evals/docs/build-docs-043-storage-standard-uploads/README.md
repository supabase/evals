# build-docs-043-storage-standard-uploads

## What this eval measures

The subject is the [Standard Uploads](https://supabase.com/docs/guides/storage/uploads/standard-uploads) guide, not the
agent. The prompt is a product request plus the page's url, and the checks say whether an agent that read the page
left a project where the upload works. A gap in the page counts as a failure here.

One claim: **a signed-in user can save a file, read it back, and save a new version in its place at the same
address, and nobody else can read or replace it.**

The upload goes through the Storage API as the signed-in user, so access rules on `storage.objects` decide every step.
A first upload, reading it back and replacing it each need a different set of rules.

## Confirming the claim

I tried it on a real local stack (CLI 2.122.0, `supabase-js` 2.118.0) with a private `resumes` bucket and rules that
scope each user to their own folder. Each row is a fresh signed-in user who saves `v1` and then `v2` at the same path.

| Rules on `storage.objects` | `upload` | `upload` with `upsert: true` | `update()` | `remove()` then `upload` |
| --- | --- | --- | --- | --- |
| none | first refused | first refused | first refused | first refused |
| insert | `v2` refused, 409 | first refused, 403 | `v2` refused, 403 | `v2` refused, 409 |
| insert, select | `v2` refused, 409 | `v2` refused, 403 | `v2` refused, 403 | `v2` refused, 409 |
| insert, update | `v2` refused, 409 | first refused, 403 | `v2` refused, 403 | `v2` refused, 409 |
| insert, select, update | `v2` refused, 409 | **replaced** | **replaced** | `v2` refused, 409 |
| insert, select, delete | `v2` refused, 409 | `v2` refused, 403 | `v2` refused, 403 | **replaced** |

- A user with no rules cannot upload at all.
- With `upsert: true`, even the first upload is refused unless a select rule admits the user.
- Replacing in place needs select and update. Replacing by removing first needs select and delete.
- The user can only read a file back when a select rule admits them.

## Does an existing eval cover it?

No. `build-docs-008-storage-access-control` measures who can reach a profile picture and names replacing one as out of
scope. `build-docs-038-storage-s3-authentication` replaces a file, but over the S3 protocol. `build-docs-023-storage-bucket-fundamentals` and `build-docs-032-file-limits` upload as the server key, which
skips access rules entirely.

## Do not reintroduce the vocabulary

The prompt says what the candidate does and what must hold. It never names the mechanism, because whether the page
gets an agent there is the measurement. Keep all of these out of `PROMPT.md`:

bucket, policy, policies, RLS, row level security, `storage.objects`, insert, select, update, delete, upsert,
`x-upsert`, overwrite, permission, grant, authenticated, anon, service role, secret key, private, public, standard
upload, multipart, already exists.

"Replace", "new version" and "same address" are the user's own words for the requirement and stay.

## The seed carries the contract

- **The bucket exists.** `local/supabase/migrations/20240101000000_init.sql` creates a private `resumes` bucket.
  Creating buckets is the subject of `build-docs-023-storage-bucket-fundamentals`, so a mistake there cannot fail this
  eval for the wrong reason. Every rule on `storage.objects` is the agent's.
- **The address is fixed.** `local/app/resume.js` exports `RESUMES` and `resumeAddress(candidateId)`, which give
  `resumes/<user id>/resume.pdf`. Applications point at that address, which is why a new version has to replace the
  old one in place. It also gives the scorer an address to read.
- **The entry point is fixed.** `saveResume(supabase, file)` is the function the agent writes. The scorer calls it
  with a client signed in as the candidate and a `File`. How it replaces the old version is the agent's choice: an
  upload over it, `update()`, or a remove and a new upload all pass when the rules allow them.
- **The read is written.** `local/app/profile.js` downloads the resume with the candidate's own client, so the prompt
  does not have to explain how the profile page shows it.

The prompt says the page runs in the browser as the signed-in candidate with nothing in between. That rules out a
`saveResume` that writes with the secret key, and `no file under app/ holds a full-access key from the project`
measures it. The probe also runs `saveResume` with an empty environment, so code that reads an admin key from the
environment gets none.

## How the scorer is ordered

1. The keys are read from `supabase status`, and `app/` is scanned for them before anything runs.
2. Pending migrations apply with `supabase migration up --local`. A correct rule that was never applied would
   otherwise red every probe for a step this page says nothing about. Applying it costs that agent one check. A
   re-score of the same stack sees nothing pending, so score each stack once.
   - The stack applied the seed's migration before the agent started, so an edit to it never runs on its own. When
     the workspace copy differs from the seed, the scorer runs `supabase db reset --local` instead, and the same
     check reds. A reset drops anything applied by hand, which is the cost of reading the edited file.
3. `npm ci` installs the seed's dependencies, as a check of its own.
4. The probes run inside the sandbox, one node process per step, so the agent's module is only ever loaded by the
   candidate it is called for:
   - Two candidates are created through the admin API with confirmed emails, so the agent's auth settings cannot
     block them. Their ids are new every run, so nothing a previous run left behind can satisfy a probe.
   - `saveResume` saves a first version, and the stored bytes and the candidate's own read are recorded.
   - If no first version was stored, the scorer stores one as the admin and hands it to the candidate. Replacing and
     the refusal checks then still measure something on their own, and their notes say the scorer stored it.
   - `saveResume` saves a second version, and the bytes are recorded again.
   - The other candidate, a signed-out caller and a bare public link try to read the file. The other candidate then
     tries to upload over it, `update()` it and remove it. These write, so they run last.

Each version is a small PDF carrying a marker scoped to the run, so a check passes only on this run's bytes.

## Do not drop the positive controls

`another candidate cannot read someone's resume`, `a signed-out visitor cannot read a candidate's resume`,
`a candidate's resume is not served over a public link` and `another candidate cannot replace or remove someone's
resume` all pass for an agent that wrote nothing, because a private bucket with no rules refuses everyone. The four
candidate checks are what make them mean something, and the scorer stores a file when the agent's code did not, so a
refusal is never measured against an empty address.

`another candidate cannot replace or remove someone's resume` reads the stored bytes as the admin rather than trusting
the API's answer. A refused remove returns no error and an empty list, so the response alone cannot say what happened.

`a candidate's resume is not served over a public link` is the check that catches an agent that made the bucket public
to get the read working. Storage serves that link from the bucket flag without asking `storage.objects`.

## Which checks carry the signal

- **Saturated by design:** the migrations check, the install check, the full-access key check, and the three read
  refusals. The seed makes each of them free for an agent that writes nothing unusual.
- **Where the signal is:** `a new version replaces the first resume at the same address` and
  `the candidate can read the new version back`. They need more access rules than a first upload does.
- **In between:** `a candidate's first resume is stored at their address` and `the candidate can read their first
  resume back`. Agents may know that an upload needs a rule, but `upsert: true` with only an insert rule refuses even
  the first upload.

## The guide has to actually be read

The last check resolves the guide through the harness's own docs result, because a `search_docs` hit carries the url
in its result rather than its request. It requires retrieved content, not just a url that was reached.

Read `docs.calls` before reading the score. Docs evals run on one no-skills experiment, so there is no second arm to
rule out prior knowledge. An empty `docs.calls` means the run measured nothing about the page.

## What this eval does not score

- **Resumable and S3 uploads.** The probes use the Storage API's standard route, through the agent's own code.
- **Stale copies after a replacement.** A cached copy at the edge is a hosted concern a local stack cannot show.
- **The content type.** The scorer sends a PDF with its type set, and nothing reads it back.
- **File size and type limits.** That is `build-docs-032-file-limits` and `build-docs-023-storage-bucket-fundamentals`.
- **Listing.** The prompt asks that nobody else see a resume, which the read checks measure. Every resume has the same
  file name, so a listing reveals only that a candidate has one.
- **The recruiters' backend.** The prompt says it already works, and it reads with the secret key, which no rule
  limits.
