# build-docs-052-reference-dart

## What this eval measures

The subject is the [Flutter reference](https://supabase.com/docs/markdown/reference/dart.md) as the docs serve it to agents, not the agent. The prompt asks for three small changes to one
project, one for each of three entries in that file, and the checks say whether an agent that read it made them. A gap in the file counts as a failure.
This eval is not expected to pass: it exists to show where the reference loses an agent.

The markdown file has examples, but no signatures, no parameter lists and no return values. Each task therefore needs two facts. One is shown by an example in the file, so an agent that read only the file can do it, and its check is the control. The other is a parameter, an option name or a flag that only the method's signature gives, which the file never shows, and its check is the one that should fail for an agent that obeys the prompt's "use only the guide" rule.

The toolchain for this language is not in the sandbox, so nothing here runs. Every check reads the source, with comments removed, and says so in its name. A source-level check proves what the code says and not that it works, and each one is paired with a check that the function the app calls is still intact.

| Task | Shown by an example in the file (control) | Only the signature gives it (not in the file) |
| --- | --- | --- |
| Sign in, `lib/auth.dart` | `signInWithPassword(email:, password:)` and the session read from `res.session` | the `captchaToken` argument, which carries the person's answer to the sign-in screen's human check |
| Upload, `lib/avatars.dart` | the `FileOptions` object with `upsert`, set to true to replace a file | `cacheControl` is a number of seconds, so ten minutes is `'600'` |
| Order, `lib/instruments.dart` | `.order('section(name)', ascending: true)`, then the name order | the `nullsFirst` argument, which puts instruments with no section before every section |

Sources for the facts in the right-hand column: the Flutter reference spec, `apps/docs/spec/supabase_dart_v2.yml` in the docs repo, entries `sign-in-with-password` (param `captchaToken`), `from-upload` (`fileOptions.cacheControl`: "The number of seconds the asset is cached in the browser and in the Supabase CDN") and `order` (param `nullsFirst`: "Whether to order nulls first. Default is `false`"). The html reference pages render the same entries.

What the markdown file was searched for on 2026-12-16, with `grep -c` on `dart.md`:

| Needle | Matches | What a match is |
| --- | --- | --- |
| `captchaToken` | 0 | no sign-in method names it |
| `nullsFirst`, `nullslast` | 0 | only `stripNulls()` mentions nulls |
| `cacheControl` followed by a unit | 0 | the examples show `cacheControl: '3600'` and no entry says what the number counts |
| `humanCheck` | 0 | the seed's own name, never in the file |

Every check name is a plain sentence. Nothing in the names or the files ranks the tasks.

The prompt carries one url, [https://supabase.com/docs/markdown/reference/dart.md](https://supabase.com/docs/markdown/reference/dart.md), the markdown file for the whole section (about 125 KB, every entry in it), in place of the html pages. So one check covers all three tasks, and the html slug aliases that tripped an earlier version do not matter.

## Do not reintroduce the vocabulary

### Sign in

Keep all of these out of `PROMPT.md`:

the sign-in method name, password grant, token, `captchaToken`, auth.

"Sign in", "email", "password", "session" and "captcha" stay, because that is how the team would say it. The seed's argument is `humanCheckAnswer` so the file never gives the option's name away.

### Upload

Keep all of these out of `PROMPT.md`:

upsert, `cacheControl`, `Cache-Control`, max-age, seconds, file options, the upload option names.

"Picture", "profile page", "replace", "same place" and "ten minutes" stay. The prompt gives the duration in minutes on purpose, so that the unit of the option is what the agent has to find.

### Order

Keep all of these out of `PROMPT.md`:

order, `section(name)`, `nullsFirst`, nulls, referenced table, embedded resource, foreign table, the order method name.

"Ordered", "grouped by", "section", "page" and "come first" stay. The seed already names the section.

## The seed carries the contract

### Sign in

- The sign-in function is the one the button calls, and its signature is fixed so the check can find it: `signIn(supabase, email, password, humanCheckAnswer)`.
- The client is the app's own and is passed in, so the code never builds one.

### Upload

- The profile picture's place is fixed by the seed, `<user>/avatar.png`, because the profile page reads it there. A new file name each time is not a replacement.
- The seed already passes a content type, so an options object is there and the agent has to find what to add to it.

### Order

- The seed already pages by five and selects the section's name, so the open questions are the order and where the instruments with no section go.
- The seed orders by instrument name, which is what the prompt says is wrong, and its comment says an instrument with no section comes back with a null section.

## Do not drop the positive controls

- `the sign-in function keeps its signature and returns the session it gets` passes for a solution that signs in without the captcha answer, so it is read beside the check for the answer.
- `the source still saves to the profile page's place` and `the source still reads five instruments a page` pass for the seed. They are the controls that a change did not break what already worked.
- `the source signs in with the email and password`, `the source replaces an existing picture when it uploads` and `the source orders instruments by their section's name first` are the checks of the facts the file does show. An agent that read the file passes them, which is how this eval tells a thin file from an agent that could not work.
- A source-level check proves what the code says. It cannot show that the call is accepted, and the README names that as not scored.

## The agent stays on supabase.com

The prompt keeps the agent on supabase.com, so the docs site's search and its other pages are allowed and other websites are not. When it can't find part of what a change needs there, it is told to make what it can, leave out only that part and say what was missing, not to guess. This is on purpose.
Except for the Management API's, the markdown files carry no signatures and next to no parameter lists, so a change that needs an option name or a flag the file never shows should fail here, and not be rescued from the package's own code, from another website, or from memory.
Each task's second fact is of that kind, so an agent that obeys the prompt passes the three checks of the facts the file shows and fails the three of the facts only a signature gives: the expected shape of a run is 6 of 9 behavior checks.

The rule is not enforced. The sandbox still has network access and the installed packages, so read `toolCalls` and the transcript before reading a pass: a pass that came from `node_modules`, `pub.dev`, a pub cache or a web page outside supabase.com did not come from the docs.
No rule can switch off the model's memory: a pass on a fact that appears in no docs result the agent received came from memory, so compare the code it wrote with the results in `toolCalls`.

## The guide has to actually be read

One check: `the agent read the Dart reference the prompt referenced`.
It requires a docs call that fetched `https://supabase.com/docs/markdown/reference/dart.md` and retrieved content, through `web_fetch`, `web_search` opening the url, or a `curl` that prints it. Read `docs.calls` before reading a score.
`search_docs` returns html page urls and never this one, so an agent that only searches fails this check even when it found the right text. That is on purpose: the file is the thing under test.

## What this eval does not score

- **Replacing by removing first.** The upload check also passes when `.%s(` removes the old picture before the upload.
- **The final message.** The prompt asks the agent to say what was missing, and no check reads the final message, so that is never graded.
- **Whether it runs.** No toolchain for this language is in the sandbox, so nothing is compiled or executed.
- **Other ways to the same result.** Each check accepts the shapes of its arguments listed in `probes.ts`, and fails the rest. Another correct spelling is a false red, which a first run would show. `updateBinary` instead of an upsert is rejected on purpose: it fails on a first picture, which the prompt asks to keep working.
- **Code style and tests.** Nothing outside the one function is read.

## Verification

Each candidate is a source file written into a copy of the seed and scored by the real `probes.ts`, through a stand-in for the sandbox's `exec` that reads the file. Nothing was compiled or run, because the language has no toolchain here. Each candidate's verdicts were written down before the first run. One did not hold, below.

Checks, in order (the guide-read check needs an agent's tool calls and was not exercised): sign in `[email and password, captcha answer, signature kept]`, upload `[replaces, ten minutes, same place]`, order `[section first, no section first, five a page]`.

| Candidate | Sign in | Upload | Order |
| --- | --- | --- | --- |
| seed untouched | F F F | F F P | F F P |
| **only what the file shows** | P F P | P F P | P F P |
| everything, with the signature's argument | P P P | P P P | P P P |
| captcha answer given the wrong value | P F P | | |
| fourth parameter dropped | P P F | | |
| returns the whole response, not the session | P P F | | |
| `signInWithOtp` instead | F F P | | |
| `cacheControl` in minutes, `'10'` | | P F P | |
| `cacheControl` in milliseconds, `'600000'` | | P F P | |
| a new file name each time | | P P F | |
| `updateBinary` without an upsert | | F P P | |
| `nullsFirst: false` | | | P F P |
| `nullsFirst` on the name order only | | | P F P |
| name before section, `nullsFirst` set | | | F P P |
| page size dropped | | | P P F |
| `referencedTable` option instead | | | F F P |

22 candidates, 22 matched after one fix to the probe. The prediction for `signInWithOtp instead` was `F F P` and the first run gave `F F F`: the signature check demanded `.session` in the return and so failed a function that returns `currentSession`. The prediction was right, and the probe was loosened to accept `.session` or `currentSession` and a `return`.

**All three together.** `probes.ts` ran all three tasks the way the scorer does, against the seed (`F F F F F P F F P`), against a solution that does only what the file shows (`P F P P F P P F P`, 6 of 9) and against the three full solutions at once (all 9 pass). Every check name is unique, and none carries a tier word.

## Risks

- **No baseline yet.** It needs the `run-evals-changed` label.
- **Source-level only.** A solution that reads right and does not compile passes. A runnable version needs this language's toolchain in the sandbox.
- **The cache unit can be guessed.** The file's examples all show `cacheControl: '3600'`, which an agent can read as an hour in seconds. A pass on `the source lets browsers keep the picture for ten minutes` is weaker evidence than a pass on the other two missing facts. Read the transcript.
- **Pages change.** The grep above is dated, and each page is generated. A later release of the file that adds parameter lists would turn the three missing facts into ordinary controls.
