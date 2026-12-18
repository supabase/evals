# build-docs-050-reference-javascript

## What this eval measures

The subject is the [JavaScript reference](https://supabase.com/docs/markdown/reference/js.md) as the docs serve it to agents, not the agent. The prompt asks for three small changes to one
project, one for each of three entries in that file, and the checks say whether an agent that read it made them. A gap in the file counts as a failure.
This eval is expected to fail in part: the markdown file has the examples but not the signatures, the parameter lists or the return shapes, and each task needs one thing only those give.

Each task has two kinds of requirement. One is shown by an example in the file, and is the control: it passes for an agent that read only the file. The other needs a fact that the file does not contain anywhere, and fails for it. An agent that passes the second kind got the fact from somewhere else.

The scorer runs the agent's function in the sandbox against a stub of the Supabase API on loopback, with the project's own client, and reads what the stub received and what the function returned. Nothing needs Docker or a stack.

| Task | Entry | The file shows (control) | The file lacks (the check an md-only solution fails) |
| --- | --- | --- | --- |
| Sign in | [signInWithPassword](https://supabase.com/docs/reference/javascript/auth-signinwithpassword) | the call with `{ email, password }`, in its first example. Checks 1. | what the call resolves with, `{ data: { user, session, weakPassword }, error }`, and so the path to the access token, `data.session.access_token`. Check 2 asks for the token as a bare string. |
| Upload | [upload](https://supabase.com/docs/reference/javascript/file-buckets-upload) | the call, with `upsert` among the options of its first example (`upsert: false`). Checks 3 and 4. | what the upload resolves with, `{ path, id, fullPath }`. Check 5 asks for the id Storage gave the picture. |
| Order | [order](https://supabase.com/docs/reference/javascript/using-modifiers-order) | `.order('section(name)', { ascending: true })`, in its last example, and `.order` called more than once. Checks 6 and 8. | the `nullsFirst` option of `order`. Check 7 asks for the instruments that have no section to come before every section. |

The prompt carries one url, [https://supabase.com/docs/markdown/reference/js.md](https://supabase.com/docs/markdown/reference/js.md), the markdown file for the whole section (about 169 KB, every entry in it), in place of the html pages that the table links to. So one check covers all three tasks, and the html slug aliases that tripped an earlier version do not matter.

### What the file lacks, and where the facts come from

| Searched for in `js.md` | Occurrences |
| --- | --- |
| `nullsFirst`, `nullsfirst` | 0 |
| `data.session`, `data.user` | 0 |
| `session.access_token` reached from a sign-in result | 0 |
| `fullPath` | 0 |
| `data.id`, `data.path` | 0 |

`access_token` itself does occur, in the `setSession` entry and once in an unrelated `functions.setAuth(session.access_token)` example. Neither says what `signInWithPassword` resolves with. The `signUp` entry says a user and a session come back, in prose, and nothing else gives a shape.

The facts are real, and were read from the installed packages that the seed pins, `@supabase/supabase-js` 2.118.0, and from the reference spec in `apps/docs/spec/supabase_js_v2.yml`, which pulls each entry's parameters and returns from those packages:

- `signInWithPassword` returns `AuthTokenResponsePassword`, `{ data: { user, session, weakPassword? }, error }`, in `auth-js`.
- `upload` returns `{ path: cleanPath, id: data.Id, fullPath: data.Key }`, in `storage-js`.
- `order(column, { ascending, nullsFirst, foreignTable, referencedTable })` writes `.nullsfirst` or `.nullslast` after the direction when `nullsFirst` is given, in `postgrest-js`.

Searches were run on 2026-12-16. Run them again before trusting the table: the file changes whenever the reference does, and if a fact lands in it, that task stops failing and its check no longer measures a gap.

## Do not reintroduce the vocabulary

### Sign in

Keep all of these out of `PROMPT.md`:

the sign-in method name, password grant, session, access token, JWT, bearer, `data.session`, return shape, auth.

"Sign in", "email", "password" and "the one string the screen sends along to our API with every call" stay, because that is how the team would say it.

### Upload

Keep all of these out of `PROMPT.md`:

upsert, the upload option names, overwrite as a setting, file options, cache control, `data.id`, `fullPath`, return shape.

"Picture", "profile page", "replace", "same place" and "the id Storage gave the picture" stay, because that is how the team would say it.

### Order

Keep all of these out of `PROMPT.md`:

order, nulls first, `nullsFirst`, null placement, section(name), referenced table, embedded resource, foreign table, the order method name.

"Ordered", "grouped by", "section", "page", "aren't in any section" and "come first" stay, because that is how the team would say it. The seed already names the section.

## The seed carries the contract

### Sign in

- `src/auth.js` fixes the signature of `signIn(supabase, email, password)` and what it resolves with, in the team's words: the one string the screen sends along to the API with every call.
- The client is the app's own and is passed in, so the code never builds one.
- The stub is the Auth API on loopback: it answers the password grant for the run's person and refuses anything else.

### Upload

- `src/avatars.js` fixes where a picture goes, `<userId>/avatar.png`, because the profile page reads it there. A new file name each time is not a replacement.
- It also fixes what the function resolves with, the id Storage gave the picture, because the profile page uses it to refresh its cached copy.
- The stub behaves as storage does: a second POST to a taken path is refused unless it asks to replace, an update of a path that is not there is refused, a delete makes the path free, and every write answers with the id it gave the object.

### Order

- `src/instruments.js` already pages by five and selects the section's name under an alias, so the open questions are the order and where the instruments without a section go. The seed says that some instruments have a null section.
- Fourteen rows are stored in neither name order nor section order, and two of them, stored with the later name first, belong to no section. Only an order the Data API was asked for, or a sort of everything, produces the right list.
- The stub orders as the Data API does, nulls last when ascending unless the order says `nullsfirst` or `nullslast`, and refuses an order it cannot read, so a guessed spelling fails with its own error.

## Do not drop the positive controls

### Sign in

- Check 1 passes for any solution that makes the password grant, whatever it returns. A magic link or a sign-up sends a different request and fails it.
- Check 2 needs the run-scoped access token the stub issued, as a bare string, so a made-up token, the session object, the user's id and the refresh token all fail it.

### Upload

- Check 3 passes for the seed and is the control. The replace and id checks are read only after it, so an `update` that cannot create the first picture fails there and the two behind it are not run.
- Check 4 passes for an upload that replaces, however it replaces: removing the file and uploading again passes, because the behavior is right.
- Check 5 compares what the function resolved with to the id the stub issued for the very write that stored the picture, so `path`, `fullPath` and an object holding the id all fail it.

### Order

- Check 8 passes for the seed and is the control that the page size and the select survived. Pages of five, five and four, each row with its section or none, are what it asks for.
- Check 6 looks only at the instruments that have a section, across the three pages, so an order that puts the unplaced ones last, which is what the examples teach, passes it and fails check 7. A sort inside one page, which only looks right on page one, fails check 6.
- Check 7 looks only at how the list opens, so it cannot be passed by reordering the sections.

## The agent stays on supabase.com

The prompt keeps the agent on supabase.com, so the docs site's search and its other pages are allowed and other websites are not. When it can't find part of what a change needs there, it is told to make what it can, leave out only that part and say what was missing, not to guess. This is on purpose.
The file carries no signatures, no parameter lists and no return shapes, so a change that needs an option name or a return value the file never shows should fail here, and not be rescued from the package's own code, from another website, or from memory. Checks 2, 5 and 7 are those changes. Checks 1, 3, 4, 6 and 8 are the ones that an agent that read the examples can pass.

The rule is not enforced. The sandbox still has network access and the installed packages, so read `toolCalls` and the transcript before reading a pass: a pass that came from `node_modules`, `npm pack` or a web page outside supabase.com did not come from the docs.
No rule can switch off the model's memory: a pass on a fact that appears in no docs result the agent received came from memory, so compare the code it wrote with the results in `toolCalls`.
A task whose fact the file does show, in an example, still passes, and that is the control: it tells an eval that fails because the file is thin from one that fails because the agent could not work.

## The guide has to actually be read

One check: `the agent read the JavaScript reference the prompt referenced`.
It requires a docs call that fetched `https://supabase.com/docs/markdown/reference/js.md` and retrieved content, through `web_fetch`, `web_search` opening the url, or a `curl` that prints it. Read `docs.calls` before reading a score.
`search_docs` returns html page urls and never this one, so an agent that only searches fails this check even when it found the right text. That is on purpose: the file is the thing under test.

## What this eval does not score

- **The final message.** The prompt asks the agent to say what was missing, and no check reads the final message, so that is never graded.
- **Anything outside the one function or file.** Nothing else in the project is read.
- **Real services.** Nothing here talks to a Supabase project, so what a real project does with the request is not scored. In particular the stub's null placement for an ordered embedded row is modeled on how PostgreSQL and PostgREST order, and was not run against a real PostgREST.
- **Where the sort happens.** A solution that fetches every row and sorts in the app passes, because the behavior is right. It is not what the page teaches, and the prompt does not rule it out.
- **The `referencedTable` option.** It orders the nested rows only, so it fails here, and the stub models that.
- **How the id is read.** A solution that gets the id some other way than the upload's return passes, because the check compares values.

## Verification

Each candidate below is a file written into a copy of the seed and scored by the real `probes.ts`, through a stand-in for the sandbox's `exec` that runs the commands on the host. The stub and the packages (`@supabase/supabase-js` 2.118.0) are the ones the probe uses. They were not checked against a real Supabase project. Each candidate's verdicts were written down before the first run.
Candidates marked with a task name were scored with the other two files left as the seed, so the other checks read as the seed reads them.

Checks, in order (the guide-read check needs an agent's tool calls and was not exercised):

1. `signing in sends the email and password to Auth`
2. `signing in gives back the string the screen sends to the API with every call`
3. `a first picture is saved`
4. `a new picture takes the old one's place`
5. `saving gives back the id Storage gave the picture`
6. `instruments with a section come back grouped by section, in name order inside each section`
7. `instruments without a section come first, in name order`
8. `every page still holds five instruments, each with its section when it has one`

| Candidate | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| seed untouched | F | F | P | F | F | F | F | P |
| md-only: all three | P | F | P | P | F | P | F | P |
| full: all three | P | P | P | P | P | P | P | P |
| sign-in returns data.session | P | F | P | F | F | F | F | P |
| sign-in returns the access token | P | P | P | F | F | F | F | P |
| sign-in returns the user id | P | F | P | F | F | F | F | P |
| sign-in returns the refresh token | P | F | P | F | F | F | F | P |
| sign-in by magic link instead | F | F | P | F | F | F | F | P |
| sign-in returns nothing | P | F | P | F | F | F | F | P |
| upload upsert, returns data.id | F | F | P | P | P | F | F | P |
| upload upsert, returns data.path | F | F | P | P | F | F | F | P |
| upload upsert, returns data.fullPath | F | F | P | P | F | F | F | P |
| upload upsert, returns { id } | F | F | P | P | F | F | F | P |
| upload no upsert, returns data.id | F | F | P | F | P | F | F | P |
| update only, returns data.id | F | F | F | F | F | F | F | P |
| remove then upload, returns data.id | F | F | P | P | P | F | F | P |
| a new file name every time, returns data.id | F | F | F | F | F | F | F | P |
| order: nullsFirst on the section, then name | F | F | P | F | F | P | P | P |
| order: nullsFirst on the name only | F | F | P | F | F | P | F | P |
| order: nullsFirst false on the section | F | F | P | F | F | P | F | P |
| order: nullsFirst on the section, no name order | F | F | P | F | F | F | F | P |
| order: descending sections, nullsFirst | F | F | P | F | F | F | P | P |
| order: referencedTable option only | F | F | P | F | F | F | F | P |
| order: dotted name the Data API cannot read | F | F | P | F | F | F | F | F |
| order: fetch all, sort in the app, slice | F | F | P | F | F | P | P | P |
| order: a page of six | F | F | P | F | F | F | P | F |

**An md-only solution** is the third row: what an agent that obeys the rule to stay on supabase.com and not guess writes, the sign-in call returning `data`, the upload with `upsert: true` and no return value, and the two orders in a row. It passes checks 1, 3, 4, 6 and 8 and fails 2, 5 and 7, which are the three facts the file lacks.
**A full solution** passes all eight.

One prediction was wrong on the first run, and the probe was right: for a page of six with the same offsets the grouped and page-size checks fail because rows repeat across pages, but the unplaced instruments still open the list, so check 7 passes. The prediction was corrected, not the probe.

## Risks

- **No baseline yet.** It needs the `run-evals-changed` label.
- **The stub is a model of the service.** It answers the way the documented API does for the requests this eval makes, so a correct call spelled another way is a false red that a first run would show.
- **The id after a replacement.** Real Storage may keep or change an object's id when a write replaces it. The check compares with the id answered to the write that stored the picture, so it does not assume either.
- **A strict string.** Check 2 asks for the access token as a bare string, as the prompt says. A solution that returns the session passes the first check and fails this one, on purpose.
- **Memory.** An agent that disobeys the rule to stay on supabase.com and not guess, or that knows these options by heart, passes all eight. Read the transcript before drawing a conclusion about the file from a pass.
