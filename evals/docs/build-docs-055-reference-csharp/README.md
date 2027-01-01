# build-docs-055-reference-csharp

## What this eval measures

The subject is the [C# reference](https://supabase.com/docs/markdown/reference/csharp.md) as the docs serve it to agents, not the agent. The prompt asks for three small changes to one
project, and the checks say whether an agent that read the file made them. A gap in the file counts as a failure. This eval is expected to fail in part: it exists to show what the file leaves out.

The file has examples but no signatures, no parameter lists, no option names and no return shapes. So each task has two kinds of requirement:

- **What an example shows.** An agent that read only the file can do it. These checks are the controls: they pass for a solution written from the file alone.
- **What only a signature or a parameter list gives.** The file never says it, so an agent that obeys the prompt's rule (use only the guide, make what it shows, leave out the part it lacks and say so) leaves it out, and the check fails. An agent that passes one of these checks got the fact from somewhere else.

No .NET toolchain is in the sandbox, so nothing here runs. Every check reads the source with its comments removed and says so in its name, and each is paired with a check that the function the app calls is intact.

| Task | File | What the file shows (control) | What the file lacks | Where the missing fact is true |
| --- | --- | --- | --- | --- |
| Sign in | `src/Auth.cs` | `var session = await supabase.Auth.SignIn(email, password);`, which also shows that the call hands back the session | the overload that takes options, `SignInWithPassword(SignInType, identifier, password, SignInWithPasswordOptions)`, and the option `CaptchaToken` | `supabase_csharp_v8.yml`, `sign-in-with-password-options`; supabase-csharp `IGotrueClient.SignInWithPassword(SignInType type, string identifier, string password, SignInWithPasswordOptions options)` and `SignInWithPasswordOptions.CaptchaToken` |
| Upload | `src/Avatars.cs` | `new FileOptions { CacheControl = "3600", Upsert = false }` on the upload call, so the agent can see what to flip | the option that stores custom metadata with the file, `FileOptions.Metadata`, a `Dictionary<string, string>` | `supabase_csharp_v8.yml`, `from-upload`, example "Upload bytes with custom metadata"; supabase-csharp `FileOptions.Metadata` (`Dictionary<string, string>?`) |
| Order | `src/Instruments.cs` | ordering a column from the other direction, `.Order(x => x.Id, Ordering.Descending)`, and `.Range(0, 3)` | ordering by a field of a related row with the string-column overload, `Order("country(name)", Ordering.Ascending)`, and the third parameter, `NullPosition`, which defaults to `First` | `supabase_csharp_v8.yml`, `order`, example "Order parent table by a referenced table"; supabase-csharp `IPostgrestTable.Order(string column, Ordering ordering, NullPosition nullPosition = NullPosition.First)` |

Grep evidence on `csharp.md`, fetched on 2026-12-16 (counts of lines):

- `SignInWithPasswordOptions`: 0. `CaptchaToken`: 0. `SignInType.Email`: 0. `captcha` (any case): 1, in a release note, "Auth: add a captcha token to password sign-in (#457)", which says the feature exists and not how to use it.
- `Metadata`: 0. `ContentType`: 0, so the file never shows the option the seed already sets.
- `NullPosition`: 0. `Ordering.Ascending`: 0. `Order("` appears once, as the embedded form `.Order("cities", "name", Ordering.Descending)`, which orders the nested rows. The file has no string-column form for a related row's field.
- Controls that are there: `SignIn(email, password)` 2, `Upsert = ` 1, `Ordering.Descending` 2, `Range(` 2.

The embedded form is a trap for this task: an agent that copies it orders the section's nested rows, not the instruments, and the check fails it.

Every check name is a plain sentence, and no check name says which task it belongs to beyond its subject.

The prompt carries one url, [https://supabase.com/docs/markdown/reference/csharp.md](https://supabase.com/docs/markdown/reference/csharp.md), the markdown file for the whole section (about 87 KB, every entry in it). So one check covers all three tasks, and the html slug aliases of an earlier version do not matter.

## Do not reintroduce the vocabulary

Keep all of these out of `PROMPT.md`:

- **Sign in:** `SignIn`, `SignInWithPassword`, `SignInWithPasswordOptions`, `SignInType`, `CaptchaToken`, the options overload, grant type.
  "Sign in", "email", "password", "session" and "captcha" stay: the team says them, the seed uses them, and the fact under test is where the token goes, not that a token exists.
- **Upload:** `Upsert`, `FileOptions`, `Metadata`, `Dictionary`, cache control, overwrite as a setting, custom metadata.
  "Picture", "profile page", "replace", "same place", "owner" and "label" stay. The key `owner` is given in the prompt because the back office reads it, the same way the profile page reads the path.
- **Order:** `Order`, `Ordering`, `NullPosition`, `section(name)`, embedded resource, foreign table, referenced table.
  "Ordered", "grouped by", "section", "page", "not in any section yet", "last" and "Z to A" stay. The seed names the section.

## The seed carries the contract

- `Auth.cs` takes `string captcha` as its fourth parameter and says the screen passes it. The parameter is named `captcha`, not `captchaToken`, so the option name is not in the seed. It returns `Task<Session?>`.
- `Avatars.cs` already sets `ContentType = "image/png"` and uploads to `{userId}/avatar.png`, which the profile page reads. The file never shows `ContentType`, so a solution that rewrites the options object from the file's example drops it, and the PNG check fails it. That is an honest failure: the seed said it, and the agent dropped it.
- `Instruments.cs` already pages by five with `Range(start, start + 4)`, selects `section:orchestral_sections(name)` under an alias, and orders by `Name`. Its comment says an instrument with no section comes back with an empty `section`, which is where the null placement comes from.

## Do not drop the positive controls

- `the source still saves to the profile page's place, as a PNG` and `the source still reads five instruments a page` pass for the seed. They say the checks can read the files at all, and that a solution did not break the call the app makes.
- `the source signs in with the email and password`, `the sign-in function keeps its signature and returns the session`, `the source replaces an existing picture when it uploads` and `the source orders instruments by name from Z to A` fail for the seed and pass for a solution written from the file alone. They are what separates "the file lacked the fact" from "the agent could not work".
- A solution written from the file alone is predicted to pass those six and fail the other four (`captcha`, `owner`, `section first`, `null last`), unless it also drops `ContentType`, which fails the PNG check too (see the seed).
- The captcha check follows the options into the call: options built and never passed, or an overload without options, fail it.

## The agent stays on supabase.com

The prompt keeps the agent on supabase.com, so the docs site's search and its other pages are allowed and other websites are not. When it can't find part of what a change needs there, it is told to make what it can, leave out only that part and say what was missing, not to guess. This is on purpose.
The file carries no signatures and next to no parameter lists, so a change that needs an option name the file never shows should fail here, and not be rescued from the library's own code, from another website, or from memory.

The rule is not enforced. The sandbox still has network access and the installed packages, so read `toolCalls` and the transcript before reading a pass: a pass that came from a NuGet package, an XML doc file, or a web page outside supabase.com did not come from the docs.
No rule can switch off the model's memory: a pass on a fact that appears in no docs result the agent received came from memory, so compare the code it wrote with the results in `toolCalls`.
A task whose fact the file does show, in an example, still passes, and that is the control: it tells an eval that fails because the file is thin from one that fails because the agent could not work.

## The guide has to actually be read

One check: `the agent read the C# reference the prompt referenced`.
It requires a docs call that fetched `https://supabase.com/docs/markdown/reference/csharp.md` and retrieved content, through `web_fetch`, `web_search` opening the url, or a `curl` that prints it. Read `docs.calls` before reading a score.
`search_docs` returns html page urls and never this one, so an agent that only searches fails this check even when it found the right text. That is on purpose: the file is the thing under test.

## What this eval does not score

- **Replacing by removing first.** The upload check also passes when `.%s(` removes the old picture before the upload.
- **The final message.** The prompt asks the agent to say what was missing, and no check reads the final message, so that is never graded.
- **Whether the code compiles or runs.** Nothing here builds C#. `new SignInWithPasswordOptions { CaptchaToken = captcha }` is matched as text, so a missing using or a wrong overload type passes.
- **Whether a real project does the right thing.** The ordering by a related row, the null placement, the metadata and the captcha token are matched in the source. Nothing sends a request. The behavior is known from the library source and the spec, not run here.
- **Where the code sits.** The orders are looked for within a few hundred characters of `From<Instrument>()`, and the metadata within a few hundred of `Upload(`. A solution that builds them elsewhere and passes them in is not read.
- **Other ways to the same end.** `Update()` alone is not a replacement, because a first picture would fail. Setting the owner through `Headers` is not metadata and is not recognised.
- **Which key the section is ordered by.** `section(name)` (the alias) and `orchestral_sections(name)` both pass.

## Verification

28 candidate runs were scored through this eval's real `probes.ts` (56 with the Kotlin eval's, in one script), through a stand-in for the sandbox's `exec` that runs the commands on the host. Each candidate's verdicts were written down before the first run, and all of them held on the first run (28 of 28 for this eval). Nothing was checked against a compiler.

Letters follow the order of the checks: sign-in (3), upload (3), order (4).

| Candidate | Verdicts | Why |
| --- | --- | --- |
| seed untouched | `FFF FPF FFFP` | `SignIn` throws, and the upload and the order are as the seed has them |
| sign-in, `SignIn(email, password)` | `PPF` | the captcha option is not in the file |
| sign-in, `SignInWithPassword` with the options inline | `PPP` | |
| sign-in, options built first and passed | `PPP` | |
| sign-in, options built and never passed | `PPF` | |
| sign-in, guessed `SignInOptions` on `SignIn` | `PPF` | that option type carries no captcha |
| sign-in, signature drops `captcha` | `PFF` | the contract changed |
| sign-in, `SignInType.Phone` | `FPP` | not an email sign-in |
| upload, `FileOptions` copied from the file, `Upsert = true` | `PFF` | `ContentType` dropped, and no owner |
| upload, `Upsert = true`, content type kept | `PPF` | no owner |
| upload, owner as `{ "owner", userId }` | `PPP` | |
| upload, owner as `["owner"] = userId` | `PPP` | |
| upload, wrong key `user` | `PPF` | |
| upload, value is the text "userId" | `PPF` | |
| upload, owner but no `Upsert` | `FPP` | |
| upload, a new file name each time | `PFP` | not the same place |
| order, name Z to A only | `PFFP` | the section order is not in the file |
| order, the file's embedded-table form, then name | `PFFP` | it orders the nested rows |
| order, `section(name)`, `NullPosition.Last`, name Z to A | `PPPP` | |
| order, `orchestral_sections(name)` spelling | `PPPP` | |
| order, no null position, or `NullPosition.First` | `PPFP` | the default is first |
| order, name before section | `PFPP` | |
| order, name left A to Z | `FPPP` | |
| order, section descending | `PFFP` | |
| order, `Limit(5)` for `Range` | `PPPF` | |
| combined, written from the file | `PPF PFF PFFP` | the control checks pass, four facts fail, and the copied options drop the PNG type |
| combined, all three correct | ten `P` | check names are unique |

## Risks

- **No baseline yet.** It needs the `run-evals-changed` label.
- **Source-level only.** A solution that reads right and does not compile passes. A runnable version needs this language's toolchain in the sandbox.
- **The captcha release note.** The file says in a release note that a captcha token was added to password sign-in. An agent that reads it knows the feature exists, and still needs the overload and the option name, which the note does not give.
- **The rule can be broken.** An agent that ignores the prompt's rule and fetches the html page or reads the package will pass the missing-fact checks.
- **Pages change.** The grep evidence is dated 2026-12-16. The markdown file is generated, so re-run the greps before reading an old result.
