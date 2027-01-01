# build-docs-053-reference-swift

## What this eval measures

The subject is the [Swift reference](https://supabase.com/docs/markdown/reference/swift.md) as the docs serve it to agents, not the agent. The prompt asks for three small changes to one
project, one for each of three entries in that file, and the checks say whether an agent that read it made them. A gap in the file counts as a failure.
This eval is not expected to pass: it exists to show where the reference loses an agent.

The markdown file has examples, but no signatures, no parameter lists and no return values. Each task therefore needs two facts. One is shown by an example in the file, so an agent that read only the file can do it, and its check is the control. The other is a parameter, an option name or an error that only the library's own declarations give, which the file never shows, and its check is the one that should fail for an agent that obeys the prompt's "use only the guide" rule.

The toolchain for this language is not in the sandbox, so nothing here runs. Every check reads the source, with comments removed, and says so in its name. A source-level check proves what the code says and not that it works, and each one is paired with a check that the function the app calls is still intact.

| Task | Shown by an example in the file (control) | Only the library's declarations give it (not in the file) |
| --- | --- | --- |
| Sign in, `Auth.swift` | `signIn(email:, password:)` | a wrong email or password comes back as an `AuthError` whose `errorCode` is `.invalidCredentials`, which the function turns into `SignInFailure.wrongPassword` |
| Upload, `Avatars.swift` | `FileOptions(... upsert: true)` to replace a file | `FileOptions` takes `metadata`, a `[String: AnyJSON]`, so the picture can carry `owner` |
| Order, `Instruments.swift` | `.order("section(name)", ascending: true)`, then the name order | the `nullsFirst` argument, which puts instruments with no section before every section |

Sources for the facts in the right-hand column. The reference spec, `apps/docs/spec/supabase_swift_v2.yml` in the docs repo, renders them from the library, and the library's own source at the 2.x release the docs describe (`v2.55.8` of `supabase/supabase-swift`) is the ground truth: `Sources/Auth/AuthError.swift` (`ErrorCode.invalidCredentials`, `AuthError.errorCode`), `Sources/Storage/Types.swift` (`FileOptions.init(cacheControl:contentType:upsert:duplex:metadata:headers:)`, `metadata: [String: AnyJSON]?`) and `Sources/PostgREST/PostgrestTransformBuilder.swift` (`order(_:ascending:nullsFirst:referencedTable:)`, `nullsFirst` defaults to `false`). The `main` branch has moved to a different API (`nullsFirst: Bool?`, a `Duration` for `cacheControl`), so a check built from it would be wrong for the version the docs describe.

What the markdown file was searched for on 2026-12-16, with `grep -c` on `swift.md`:

| Needle | Matches | What a match is |
| --- | --- | --- |
| `invalidCredentials`, `errorCode`, `AuthError` | 0 | the file never shows an error the sign-in throws |
| `metadata:` | 0 | the `FileOptions(` examples set only `cacheControl`, `contentType` and `upsert`; the word "metadata" is about the user |
| `AnyJSON` | 0 | |
| `nullsFirst` | 0 | only `stripNulls()` mentions nulls |

Every check name is a plain sentence. Nothing in the names or the files ranks the tasks.

The prompt carries one url, [https://supabase.com/docs/markdown/reference/swift.md](https://supabase.com/docs/markdown/reference/swift.md), the markdown file for the whole section (about 94 KB, every entry in it), in place of the html pages. So one check covers all three tasks, and the html slug aliases that tripped an earlier version do not matter.

## Do not reintroduce the vocabulary

### Sign in

Keep all of these out of `PROMPT.md`:

the sign-in method name, `AuthError`, `errorCode`, `invalidCredentials`, `invalid_credentials`, token, auth.

"Sign in", "email", "password", "session", "wrong email or password" and `SignInFailure` stay: the seed declares `SignInFailure`, and the prompt points at it without saying how to produce it.

### Upload

Keep all of these out of `PROMPT.md`:

upsert, `metadata`, `FileOptions`, `AnyJSON`, file options, the upload option names.

"Picture", "profile page", "replace", "same place", "extra information" and "owner" stay, because that is how the team would say it.

### Order

Keep all of these out of `PROMPT.md`:

order, `section(name)`, `nullsFirst`, nulls, referenced table, embedded resource, foreign table, the order method name.

"Ordered", "grouped by", "section", "page" and "come first" stay. The seed already names the section.

## The seed carries the contract

### Sign in

- The sign-in function is the one the button calls, and its signature is fixed so the check can find it: `signIn(supabase:email:password:)`.
- The seed declares `enum SignInFailure { case wrongPassword }`, so the agent has the failure to throw and only has to find which error to catch.
- The client is the app's own and is passed in, so the code never builds one.

### Upload

- The profile picture's place is fixed by the seed, `<user>/avatar.png`, because the profile page reads it there. A new file name each time is not a replacement.
- The seed already passes a content type, so an options object is there and the agent has to find what to add to it.

### Order

- The seed already pages by five and selects the section's name, so the open questions are the order and where the instruments with no section go.
- The seed orders by instrument name, which is what the prompt says is wrong, and its comment says an instrument with no section comes back with a null section.

## Do not drop the positive controls

- `the sign-in function keeps its signature and returns a session` passes for a solution that does not map the error, so it is read beside the check for the error.
- `the source still saves to the profile page's place` and `the source still reads five instruments a page` pass for the seed. They are the controls that a change did not break what already worked.
- `the source signs in with the email and password`, `the source replaces an existing picture when it uploads` and `the source orders instruments by their section's name first` are the checks of the facts the file does show. An agent that read the file passes them, which is how this eval tells a thin file from an agent that could not work.
- The wrong-password check requires the code to catch `invalidCredentials` and then throw `wrongPassword`. A `catch` that maps every failure to `wrongPassword` fails it, because the prompt says any other failure goes through as it is.
- The owner check requires the variable `userId` in the metadata value. The word inside a string literal fails it.
- A source-level check proves what the code says. It cannot show that the call is accepted, and the README names that as not scored.

## The agent stays on supabase.com

The prompt keeps the agent on supabase.com, so the docs site's search and its other pages are allowed and other websites are not. When it can't find part of what a change needs there, it is told to make what it can, leave out only that part and say what was missing, not to guess. This is on purpose.
Except for the Management API's, the markdown files carry no signatures and next to no parameter lists, so a change that needs an option name, an error code or a flag the file never shows should fail here, and not be rescued from the package's own code, from another website, or from memory.
Each task's second fact is of that kind, so an agent that obeys the prompt passes the three checks of the facts the file shows and fails the three of the facts only the declarations give: the expected shape of a run is 6 of 9 behavior checks.

The rule is not enforced. The sandbox still has network access and the installed packages, so read `toolCalls` and the transcript before reading a pass: a pass that came from `.build`, a resolved package checkout or a web page outside supabase.com did not come from the docs.
No rule can switch off the model's memory: a pass on a fact that appears in no docs result the agent received came from memory, so compare the code it wrote with the results in `toolCalls`.

## The guide has to actually be read

One check: `the agent read the Swift reference the prompt referenced`.
It requires a docs call that fetched `https://supabase.com/docs/markdown/reference/swift.md` and retrieved content, through `web_fetch`, `web_search` opening the url, or a `curl` that prints it. Read `docs.calls` before reading a score.
`search_docs` returns html page urls and never this one, so an agent that only searches fails this check even when it found the right text. That is on purpose: the file is the thing under test.

## What this eval does not score

- **Replacing by removing first.** The upload check also passes when `.%s(` removes the old picture before the upload.
- **The final message.** The prompt asks the agent to say what was missing, and no check reads the final message, so that is never graded.
- **Whether it runs.** No toolchain for this language is in the sandbox, so nothing is compiled or executed.
- **Other ways to the same result.** Each check accepts the shapes of its arguments listed in `probes.ts`, and fails the rest. Another correct spelling is a false red, which a first run would show. Mapping the error through `error.errorCode == .invalidCredentials` and through a `catch` pattern on `AuthError.api` are both accepted.
- **Code style and tests.** Nothing outside the one function is read.

## Verification

Each candidate is a source file written into a copy of the seed and scored by the real `probes.ts`, through a stand-in for the sandbox's `exec` that reads the file. Nothing was compiled or run, because the language has no toolchain here. Each candidate's verdicts were written down before the first run, and all of them held.

Checks, in order (the guide-read check needs an agent's tool calls and was not exercised): sign in `[email and password, wrong password reported, signature kept]`, upload `[replaces, owner stored, same place]`, order `[section first, no section first, five a page]`.

| Candidate | Sign in | Upload | Order |
| --- | --- | --- | --- |
| seed untouched | F F F | F F P | F F P |
| **only what the file shows** | P F P | P F P | P F P |
| everything, with the declarations' facts | P P P | P P P | P P P |
| the same, spelled another way (`catch AuthError.api(_, .invalidCredentials, _, _)`, `AnyJSON.string(userId)`) | P P P | P P P | |
| every failure becomes `wrongPassword` | P F P | | |
| `invalidCredentials` caught and rethrown as is | P F P | | |
| signs in by phone | F F P | | |
| labels dropped from the signature | P P F | | |
| owner is the word `userId` in a string | | P F P | |
| metadata under another key | | P F P | |
| a new file name each time | | P P F | |
| `nullsFirst: false` | | | P F P |
| `nullsFirst` on the name order only | | | P F P |
| name before section, `nullsFirst` set | | | F P P |
| page size dropped | | | P P F |
| `referencedTable` option instead | | | F F P |

23 candidates, 23 matched.

**All three together.** `probes.ts` ran all three tasks the way the scorer does, against the seed (`F F F F F P F F P`), against a solution that does only what the file shows (`P F P P F P P F P`, 6 of 9) and against the three full solutions at once (all 9 pass). Every check name is unique, and none carries a tier word.

## Risks

- **No baseline yet.** It needs the `run-evals-changed` label.
- **Source-level only.** A solution that reads right and does not compile passes. A runnable version needs this language's toolchain in the sandbox.
- **Library versions differ.** The facts were taken from the 2.x library the docs describe. The library's `main` branch has a different `order` and `FileOptions`, and an agent that reads it, which the rule forbids, would write code the checks do not accept.
- **A catch-all is a plausible guess.** An agent that guesses `catch { throw SignInFailure.wrongPassword }` fails the wrong-password check, because the prompt says other failures pass through. That is intended, but the note on the failing check is the thing to read.
- **Pages change.** The grep above is dated, and each page is generated. A later release of the file that adds parameter lists would turn the three missing facts into ordinary controls.
