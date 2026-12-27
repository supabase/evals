# build-docs-051-reference-python

## What this eval measures

The subject is the [Python reference](https://supabase.com/docs/markdown/reference/python.md) as the docs serve it to agents, not the agent. The prompt asks for three small changes to one
project, one for each of three entries in that file, and the checks say whether an agent that read it made them. A gap in the file counts as a failure.
This eval is expected to fail in part: the markdown file has the examples but not the signatures, the parameter lists or the return shapes, and each task needs one thing only those give.

Each task has two kinds of requirement. One is shown by an example in the file, and is the control: it passes for an agent that read only the file. The other needs a fact that the file does not contain anywhere, and fails for it. An agent that passes the second kind got the fact from somewhere else.

The toolchain for this language is not in the sandbox, so nothing here runs. Every check reads the source, with comments removed, and says so in its name. A source-level check proves what the code says and not that it works, and each check for a missing fact is paired with checks for what the examples teach.

| Task | Entry | The file shows (control) | The file lacks (the check an md-only solution fails) |
| --- | --- | --- | --- |
| Sign in | [sign_in_with_password](https://supabase.com/docs/reference/python/auth-signinwithpassword) | the call with `{"email": ..., "password": ...}`, in its first example. Checks 1 and 2. | what the call returns, an `AuthResponse` with `user` and `session`, and so the path to the access token, `response.session.access_token`. Check 3 asks for the token as a bare string. |
| Upload | [from_.upload](https://supabase.com/docs/reference/python/storage-from-upload) | the call, with `upsert` in the `file_options` of its example (`"upsert": "false"`). Checks 4 and 5. | what the upload returns, an `UploadResponse` with `path` and `full_path`. Check 6 asks for the full path, bucket name included, read from it. |
| Order | [order](https://supabase.com/docs/reference/python/order) | `.order("section(name)", desc=False)`, in its last example, and `.order` called more than once. Checks 7 and 8. | the `nullsfirst` argument of `order`. Check 9 asks for the instruments that have no section to come before every section. |

The prompt carries one url, [https://supabase.com/docs/markdown/reference/python.md](https://supabase.com/docs/markdown/reference/python.md), the markdown file for the whole section (about 84 KB, every entry in it), in place of the html pages that the table links to. So one check covers all three tasks, and the html slug aliases that tripped an earlier version do not matter.

### What the file lacks, and where the facts come from

| Searched for in `python.md` | Occurrences |
| --- | --- |
| `nullsfirst`, `nulls_first` | 0 |
| `.session` reached from a response | 0 |
| `.access_token` | 0 |
| `full_path`, `fullPath` | 0 |
| `response.path`, `.path` of an upload response | 0 |

`access_token` itself does occur, in the `set_session` entry only. The `sign_up` entry says in prose that a user and a session may be returned, and nothing gives the shape of a response.

The facts are real, and were read from the released packages and the reference spec:

- `supabase_auth` 2.34.2: `AuthResponse` has `user` and `session`, and a `Session` has `access_token`.
- `storage3` 2.34.2, the sdist from PyPI: `upload(path, file, file_options)` returns `UploadResponse` with `path`, `full_path` and `fullPath`.
- `postgrest` 2.34.2, the sdist from PyPI: `order(column, *, desc=False, nullsfirst=None, foreign_table=None)` appends `.nullsfirst` or `.nullslast` after the direction when `nullsfirst` is given. The reference spec, `apps/docs/spec/supabase_py_v2.yml`, lists the same `nullsfirst` parameter. The development branch renames it `nulls_first`, so the check accepts either spelling.

Searches were run on 2026-12-16. Run them again before trusting the table: the file changes whenever the reference does, and if a fact lands in it, that task stops failing and its check no longer measures a gap.

## Do not reintroduce the vocabulary

### Sign in

Keep all of these out of `PROMPT.md`:

the sign-in method name, password grant, session, access token, JWT, bearer, `response.session`, return shape, auth.

"Sign in", "email", "password" and "the one string the screen sends along to our API with every call" stay, because that is how the team would say it.

### Upload

Keep all of these out of `PROMPT.md`:

upsert, the upload option names, `file_options`, overwrite as a setting, cache control, `full_path`, `fullPath`, return shape.

"Picture", "profile page", "replace", "same place" and "the full path Storage reports for the picture, bucket name included" stay, because that is how the team would say it.

### Order

Keep all of these out of `PROMPT.md`:

order, nulls first, `nullsfirst`, null placement, section(name), referenced table, embedded resource, foreign table, the order method name.

"Ordered", "grouped by", "section", "page", "aren't in any section" and "come first" stay, because that is how the team would say it. The seed already names the section.

## The seed carries the contract

### Sign in

- `app/auth.py` fixes the signature of `sign_in(supabase, email, password)` and what it returns, in the team's words: the one string the screen sends along to the API with every call.
- The client is the app's own and is passed in, so the code never builds one.

### Upload

- `app/avatars.py` fixes where a picture goes, `<user_id>/avatar.png`, because the profile page reads it there, and what the function returns: the full path Storage reports, which the profile page builds the picture's address from.
- It keeps its `file_options={"content-type": "image/png"}`, so a solution only has to add to them.

### Order

- `app/instruments.py` already pages by five with `range(start, start + 4)` and selects the section's name under an alias, so the open questions are the order and where the instruments without a section go. The seed says that some instruments have a null section.

## Do not drop the positive controls

### Sign in

- Check 1 passes for any solution that makes the password call, whatever it returns. A magic link fails it. Check 2 keeps the signature and rules out the `NotImplementedError` the seed raises.
- Check 3 needs the access token read from the response's session and returned, directly or through a name. Returning the response, the session, or the user's id fails it, and so does a token that is read and not returned, or that appears only in a comment.

### Upload

- Check 5 passes for the seed and is the control that the picture still goes to `<user_id>/avatar.png`. Check 4 passes when `upsert` is set to true in the options of the upload call, or when the old picture is removed with `.remove(` before the upload.
- Check 6 needs the full path read from the upload's response and returned. A string built by hand, even the same one, fails it: the prompt asks for what Storage reports, and only the response says that. The `path` of the response fails it.

### Order

- Check 8 passes for the seed and is the control that the page size survived.
- Check 7 looks for the section order before the name order, and fails a query with no name order at all, and does not ask for anything about nulls, so an order that puts the unplaced ones last, which is what the examples teach, passes it and fails check 9.
- Check 9 looks at the arguments of the order on `section(name)` only, so asking for nulls first on the name, or only in a comment, fails it.

## The agent stays on supabase.com

The prompt keeps the agent on supabase.com, so the docs site's search and its other pages are allowed, and other websites are not. When it can't find part of what a change needs there, it is told to make what it can, leave out only that part and say what was missing, not to guess. This is on purpose.
The reference file carries no signatures, no parameter lists and no return shapes, so a change that needs an argument name or a return value the file never shows should fail here unless the site has it elsewhere. Checks 3, 6 and 9 are those changes. Checks 1, 2, 4, 5, 7 and 8 are the ones that an agent that read the examples can pass.

The rule is not enforced. The sandbox still has network access, so read `toolCalls` and the transcript before reading a pass: a pass that came from a package's own source or a web page outside supabase.com did not come from the docs.
A run on the html pages of the same section, with the stricter rule that allowed only the guide, still failed 3, 6 and 9: the html pages have no return shapes or null ordering either.

## The guide has to actually be read

One check: `the agent read the Python reference the prompt referenced`.
It requires a docs call that fetched `https://supabase.com/docs/markdown/reference/python.md` and retrieved content, through `web_fetch`, `web_search` opening the url, or a `curl` that prints it. Read `docs.calls` before reading a score.
`search_docs` returns html page urls and never this one, so an agent that only searches fails this check even when it found the right text. That is on purpose: the file is the thing under test.

## What this eval does not score

- **The final message.** The prompt asks the agent to say what was missing, and no check reads the final message, so that is never graded.
- **That the code runs.** There is no Python toolchain in the sandbox and no Supabase project behind it.
- **Every spelling of a right answer.** Check 1 accepts the credentials built into a variable before the call. Check 3 reads `.session` and `.access_token`, and check 6 reads `.full_path` or `.fullPath`, so a response read through `model_dump()` or a dict lookup fails them though it would work.
- **Anything outside the one function or file.** Nothing else in the project is read.
- **Where the sort happens.** A solution that fetches every row and sorts in the app is not what the page teaches, and fails the source checks for the order.
- **Client versions.** The checks follow the released packages named above. A version that returns something else from `upload` or `sign_in_with_password` changes what is right.

## Verification

Each candidate below is a set of files written into a copy of the seed and scored by the real `probes.ts`, through a stand-in for the sandbox's `exec` that runs `cat` on the host. Each candidate's verdicts were written down before the first run, and all of them held.
Candidates marked with a task name were scored with the other two files left as the seed, so the other checks read as the seed reads them.

Checks, in order (the guide-read check needs an agent's tool calls and was not exercised):

1. `the source signs in with the email and the password`
2. `the sign-in function keeps its signature and returns something`
3. `the sign-in function hands back the access token from the session in the response`
4. `the source replaces an existing picture when it uploads`
5. `the source still saves to the profile page's place`
6. `the save hands back the full path Storage reports for the picture`
7. `the source orders instruments by their section's name first`
8. `the source still reads five instruments a page`
9. `the source puts instruments without a section first`

| Candidate | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| seed untouched | F | F | F | F | P | F | F | P | F |
| md-only: all three | P | P | F | P | P | F | P | P | F |
| full: all three | P | P | P | P | P | P | P | P | P |
| sign-in returns response.session | P | P | F | F | P | F | F | P | F |
| sign-in reads session into a name | P | P | P | F | P | F | F | P | F |
| sign-in returns the user id | P | P | F | F | P | F | F | P | F |
| sign-in by magic link instead | F | P | F | F | P | F | F | P | F |
| sign-in reads the token, returns the response | P | P | F | F | P | F | F | P | F |
| sign-in token only in a comment | P | P | F | F | P | F | F | P | F |
| upload upsert, returns full_path | F | F | F | P | P | P | F | P | F |
| upload upsert, returns fullPath | F | F | F | P | P | P | F | P | F |
| upload upsert, returns path | F | F | F | P | P | F | F | P | F |
| upload upsert, builds the string by hand | F | F | F | P | P | F | F | P | F |
| update instead of upload, returns full_path | F | F | F | F | P | P | F | P | F |
| upload with upsert false, returns full_path | F | F | F | F | P | P | F | P | F |
| order: nullsfirst on the section | F | F | F | F | P | F | P | P | P |
| order: nulls_first on the section | F | F | F | F | P | F | P | P | P |
| order: nullsfirst on the name only | F | F | F | F | P | F | P | P | F |
| order: nullsfirst false on the section | F | F | F | F | P | F | P | P | F |
| order: name ordered before the section | F | F | F | F | P | F | F | P | P |
| order: no name order at all | F | F | F | F | P | F | F | P | P |
| order: nulls first only in a comment | F | F | F | F | P | F | P | P | F |
| order: a page of six | F | F | F | F | P | F | P | F | P |

**An md-only solution** is the second row: the sign-in call returning the response, the upload with `"upsert": "true"` and no return value, and the two orders in a row. It passes checks 1, 2, 4, 5, 7 and 8 and fails 3, 6 and 9, which are the three facts the file lacks.
**A full solution** passes all nine.

## Risks

- **No baseline yet.** It needs the `run-evals-changed` label.
- **Source checks.** They can be satisfied by code that does not run, and failed by code that does. The controls and the failing candidates above bound that, and a first run would show a false red.
- **Memory.** An agent that disobeys the rule to stay on supabase.com and not guess, or that knows these arguments by heart, passes all nine. Read the transcript before drawing a conclusion about the file from a pass.
