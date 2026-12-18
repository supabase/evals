# build-docs-054-reference-kotlin

## What this eval measures

The subject is the [Kotlin reference](https://supabase.com/docs/markdown/reference/kotlin.md) as the docs serve it to agents, not the agent. The prompt asks for three small changes to one
project, and the checks say whether an agent that read the file made them. A gap in the file counts as a failure. This eval is expected to fail in part: it exists to show what the file leaves out.

The file has examples but no signatures, no parameter lists, no option names and no return shapes. So each task has two kinds of requirement:

- **What an example shows.** An agent that read only the file can do it. These checks are the controls: they pass for a solution written from the file alone.
- **What only a signature or a parameter list gives.** The file never says it, so an agent that obeys the prompt's rule (use only the guide, make what it shows, leave out the part it lacks and say so) leaves it out, and the check fails. An agent that passes one of these checks got the fact from somewhere else.

No Kotlin toolchain is in the sandbox, so nothing here runs. Every check reads the source with its comments removed and says so in its name, and each is paired with a check that the function the app calls is intact.

| Task | File | What the file shows (control) | What the file lacks | Where the missing fact is true |
| --- | --- | --- | --- | --- |
| Sign in | `src/main/kotlin/Auth.kt` | signing in with an email and a password, `loginWith(Email) { email = …; password = … }`; getting the session back with `currentSessionOrNull()` | the option that carries a captcha token with the sign-in, `captchaToken` | `supabase_kt_v4.yml`, `sign-in-with-password`, param `config`, sub-param `captchaToken`; supabase-kt `DefaultAuthProvider.Config.captchaToken`, inherited by `Email.Config` |
| Upload | `src/main/kotlin/Avatars.kt` | the `upsert` option on an upload, `upsert = false` in its example, so the agent can see what to flip | the option that sets the stored file's type, `contentType`, and that it takes a `ContentType` | `supabase_kt_v4.yml`, `from-upload`, param `options`, sub-param `contentType`; supabase-kt `UploadOptionBuilder.contentType: ContentType?` |
| Order | `src/main/kotlin/Instruments.kt` | filtering with `eq("column", value)`, in many examples | the whole `order()` entry: the column and order parameters, ordering by a field of a related row, `nullsFirst` | `supabase_kt_v4.yml`, `order`, params `column`, `order`, `nullsFirst`, `referencedTable`; supabase-kt `PostgrestRequestBuilder.order(column, order, nullsFirst = false, referencedTable)`, which appends on a second call and sends `nullslast` unless `nullsFirst` is true |

Grep evidence on `kotlin.md`, fetched on 2026-12-16 (counts of lines):

- `captcha` (any case): 0. `captchaToken`: 0.
- `contentType`: 0. `ContentType.parse`: 0. `ContentType` appears 3 times, in HTTP header examples and in the bucket example's `allowedMimeTypes(ContentType.Image.PNG, ...)`, never as an upload option.
- `order(`: 0. `Order.`: 0. `nullsFirst`: 0. `referencedTable`: 0. There is no "Using Modifiers" section, so `order`, `limit` and `range` have no entry at all.
- Controls that are there: `loginWith(Email)` 1, `currentSessionOrNull` 1, `upsert = ` 7, `eq("` 19.

The file is also the 1.x version of the docs. It calls the module `gotrue` (`supabase.gotrue.loginWith(Email)`, 81 mentions of `gotrue`), passes `upsert` as a named argument (`upload("myIcon.png", byteArray, upsert = false)`) and reads tables as `supabase.postgrest["cities"]`. The html pages show the current API (`supabase.auth.signInWith(Email)`, `upload(path, data) { upsert = false }`). The docs repo has the same split: `supabase_kt_v1.yml` has `loginWith` 11 times and `supabase_kt_v4.yml` has it 0 times, and the file matches v1. The controls therefore accept both spellings, and the checks match method and option names, not package names (the seed uses the 3.x `io.github.jan.supabase`, the library's master uses `io.supabase`).

Every check name is a plain sentence, and no check name says which task it belongs to beyond its subject.

The prompt carries one url, [https://supabase.com/docs/markdown/reference/kotlin.md](https://supabase.com/docs/markdown/reference/kotlin.md), the markdown file for the whole section (about 76 KB, every entry in it). So one check covers all three tasks, and the html slug aliases of an earlier version do not matter.

## Do not reintroduce the vocabulary

Keep all of these out of `PROMPT.md`:

- **Sign in:** `signInWith`, `loginWith`, `Email`, `currentSessionOrNull`, `captchaToken`, the config block, grant type, token endpoint.
  "Sign in", "email", "password", "session" and "captcha" stay: the team says them, the seed uses them, and the fact under test is where the token goes, not that a token exists.
- **Upload:** `upsert`, `contentType`, `ContentType`, `ContentType.parse`, the upload options, overwrite as a setting, MIME, file options.
  "Picture", "profile page", "replace", "same place" and "type" stay. `mimeType` is the seed's own parameter name, so it is not a hint.
- **Order:** `order`, `Order.ASCENDING`, `nullsFirst`, `referencedTable`, `section(name)`, embedded resource, foreign table, `eq`, `neq`, `filter`.
  "Ordered", "grouped by", "section", "page", "retired" and "come first" stay. The seed names the `retired` column and says an instrument with no section has no `orchestral_sections` row.

## The seed carries the contract

- `Auth.kt` takes `captcha: String` as its fourth parameter and says the screen passes it. The parameter is named `captcha`, not `captchaToken`, so the option name is not in the seed. It returns `UserSession?`.
- `Avatars.kt` takes `mimeType: String` and says browsers need storage to know the type. The path `<userId>/avatar.png` is fixed because the profile page reads it there.
- `Instruments.kt` already pages by five with `range(start, start + 4)`, selects the section's name, and orders by `name`. Its comment names the `retired` column and says an instrument with no section has no row to show, which is where the null placement comes from.

## Do not drop the positive controls

- `the source still saves to the profile page's place with the picture's type in hand` and `the source still reads five instruments a page` pass for the seed. They say the checks can read the files at all, and that a solution did not break the call the app makes.
- `the source signs in with the email and password`, `the sign-in function keeps its signature and returns the session`, `the source replaces an existing picture when it uploads` and `the source leaves retired instruments out` fail for the seed and pass for a solution written from the file alone. They are what separates "the file lacked the fact" from "the agent could not work".
- A solution written from the file alone is predicted to pass those six and fail the other four (`captcha`, `type`, `order by section`, `nulls first`). If it fails a control too, read the check before blaming the file.
- The order check requires both orders, section first and then name, so a solution that replaces the name order with the section order fails it.

## The agent stays on supabase.com

The prompt keeps the agent on supabase.com, so the docs site's search and its other pages are allowed and other websites are not. When it can't find part of what a change needs there, it is told to make what it can, leave out only that part and say what was missing, not to guess. This is on purpose.
The file carries no signatures and next to no parameter lists, so a change that needs an option name the file never shows should fail here, and not be rescued from the library's own code, from another website, or from memory.

The rule is not enforced. The sandbox still has network access and the installed packages, so read `toolCalls` and the transcript before reading a pass: a pass that came from `node_modules`, a Gradle cache, or a web page outside supabase.com did not come from the docs.
No rule can switch off the model's memory: a pass on a fact that appears in no docs result the agent received came from memory, so compare the code it wrote with the results in `toolCalls`.
A task whose fact the file does show, in an example, still passes, and that is the control: it tells an eval that fails because the file is thin from one that fails because the agent could not work.

## The guide has to actually be read

One check: `the agent read the Kotlin reference the prompt referenced`.
It requires a docs call that fetched `https://supabase.com/docs/markdown/reference/kotlin.md` and retrieved content, through `web_fetch`, `web_search` opening the url, or a `curl` that prints it. Read `docs.calls` before reading a score.
`search_docs` returns html page urls and never this one, so an agent that only searches fails this check even when it found the right text. That is on purpose: the file is the thing under test.

## What this eval does not score

- **Replacing by removing first.** The upload check also passes when `.%s(` removes the old picture before the upload.
- **The final message.** The prompt asks the agent to say what was missing, and no check reads the final message, so that is never graded.
- **Whether the code compiles or runs.** Nothing here builds Kotlin. `contentType = ContentType.parse(mimeType)` is matched as text, so a wrong import or a missing dependency passes.
- **Whether a real project does the right thing.** The ordering by a related row, the null placement and the captcha token are matched in the source. Nothing sends a request. The behavior is known from the library source and the spec, not run here.
- **Where the code sits.** The retired filter, the orders and the captcha are looked for within a few hundred characters of the call they belong to. A solution that builds the block elsewhere and passes it in is not read.
- **Other ways to the same end.** `update()` alone is not a replacement, because a first picture would fail. A `filter { … }` form for the retired rule other than `eq`, `neq` or the infix `eq` is not recognised.
- **The package names.** The seed's imports are not checked, so either the 3.x or the master package passes.

## Verification

28 candidate runs were scored through this eval's real `probes.ts` (56 with the C# eval's, in one script), through a stand-in for the sandbox's `exec` that runs the commands on the host. Each candidate's verdicts were written down before the first run, and all of them held on the first run (28 of 28 for this eval). Nothing was checked against a compiler.

Letters follow the order of the checks: sign-in (3), upload (3), order (4).

| Candidate | Verdicts | Why |
| --- | --- | --- |
| seed untouched | `FFF FPF FFFP` | the three functions are unbuilt apart from what the seed already does |
| sign-in, written from the file (`loginWith`, `currentSessionOrNull`) | `PPF` | the captcha option is not in the file |
| sign-in, `signInWith` and `captchaToken = captcha` | `PPP` | |
| sign-in, guessed `this.captcha = captcha` | `PPF` | the option name is wrong |
| sign-in, captcha ok, returns null | `PFP` | the session is not returned |
| sign-in, signature drops `captcha` | `PFF` | the contract changed |
| sign-in, `signUpWith` | `FPF` | not a sign-in |
| upload, `upsert = true` as a named argument | `PPF` | the type is not set |
| upload, `upsert` and `contentType = ContentType.parse(mimeType)` | `PPP` | |
| upload, `contentType = mimeType` | `PPF` | a String is not a `ContentType` |
| upload, `contentType` but no `upsert` | `FPP` | |
| upload, a new file name each time | `PFP` | not the same place |
| upload, signature drops `mimeType` | `PFF` | the contract changed |
| upload, `update()` alone | `FPF` | the first picture would fail |
| order, retired filter and the name order kept | `PFFP` | the section order is not in the file |
| order, all of it | `PPPP` | |
| order, no `nullsFirst` | `PPFP` | nulls go last by default |
| order, name before section | `PFPP` | |
| order, `referencedTable` misuse | `PFFP` | it orders the nested rows only |
| order, name order dropped | `PFPP` | |
| order, `limit(5)` for `range` | `PPPF` | |
| order, `neq("retired", true)`, infix `eq false`, positional `true` | `PPPP` | other accepted forms |
| order, `eq("retired", true)` | `FPPP` | the filter is inverted |
| order, no retired filter | `FPPP` | |
| combined, written from the file | `PPF PPF PFFP` | six controls pass, four facts fail |
| combined, all three correct | ten `P` | check names are unique |

## Risks

- **No baseline yet.** It needs the `run-evals-changed` label.
- **Source-level only.** A solution that reads right and does not compile passes. A runnable version needs this language's toolchain in the sandbox.
- **The file is out of date, not just thin.** It documents the 1.x API. An agent that follows it writes `gotrue` code that the current library does not have. The controls accept that, so the eval measures the missing facts and not the version. The version gap is a finding for the docs team.
- **The rule can be broken.** An agent that ignores the prompt's rule and fetches the html page or the library source will pass the missing-fact checks.
- **Pages change.** The grep evidence is dated 2026-12-16. The markdown file is generated, so re-run the greps before reading an old result.
