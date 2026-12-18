# build-docs-059-reference-server

## What this eval measures

The subject is the [Server SDK reference](https://supabase.com/docs/markdown/reference/server.md) as the docs serve it to agents, not the agent. The prompt asks for three small changes to one
project, one in each of three files, and the checks say whether an agent that read the file made them. A gap in the file counts as a failure.
This eval is expected to fail in part: it exists to show where the reference loses an agent.

The markdown file has examples and the list of auth modes, but the entries for the context a handler receives (`SupabaseContext`) and for the config of `withSupabase` (`WithSupabaseConfig`) list no fields.
Each task therefore has a part the file shows, which passes for an agent that read only the file, and a part that only the signature shows, which does not.
The agent is also told to use only the guide, so an agent that obeys leaves the second part alone and says what was missing, and a pass on it did not come from the guide.

The scorer imports the agent's fetch handler in the sandbox, points the SDK at keys made for the run through the environment, and sends it `Request`s, then reads the responses. Nothing needs Docker or a stack.

| Task | File | The file shows (passes with the file alone) | Only the signature shows (fails with the file alone) |
| --- | --- | --- | --- |
| billing | `src/billing.js` | Named keys: `auth: 'secret:<name>'`, and a list of modes, from the `AuthModeWithKey` entry's examples (`publishable:mobile`, `secret:*`, `['user', 'publishable:web_app']`). Callers outside the list get a `401`. | `ctx.authKeyName`, the name of the key that was used. |
| mobile | `src/mobile.js` | `auth: ['publishable', 'secret']`, from the `AuthMode` and `AuthConfig` entries, and that the bare modes match the `default` key. | `ctx.authMode`, which of the modes matched. |
| public | `src/public.js` | `auth: ['user', 'none']` ("optional user", in the `AuthConfig` entry), that a bad token is refused, and `ctx.userClaims?.id`. | `audience`, the option that refuses a token made for another audience. |

Every check name is a plain sentence. There is no scale of difficulty across the three tasks; each is judged by what it needs.

The prompt carries one url, [https://supabase.com/docs/markdown/reference/server.md](https://supabase.com/docs/markdown/reference/server.md), the markdown file for the whole section (about 79 KB, every entry in it), in place of the html pages. One check covers the three tasks.

### Where each fact comes from

Checked on 2026-12-16 against a copy of the file (78,528 bytes). `grep -c` counts lines of the file that hold the text, in any entry or paragraph:

| Fact | In the file | Source of the fact |
| --- | --- | --- |
| `authKeyName` | 0 | `@supabase/server` 1.10.0, `dist/types-BlL4fOnz.d.mts`, `SupabaseContext.authKeyName` ("the auth key name of the API key that was used", omitted for `user` and `none`); `apps/docs/spec/reference/server/v1/server.json` |
| `ctx.authMode` | 0 | same file, `SupabaseContext.authMode`; `authMode` is in the file once, in a sentence that names it as part of the context, and its values are the `AuthMode` entry's |
| `audience` | 0 | same file, `WithSupabaseConfig.audience`: "accepted `aud` claim value(s) for `user` mode. When set, a token without `aud` is rejected" |
| `supabaseOptions` (for comparison) | 0 | same file, `WithSupabaseConfig.supabaseOptions` |

`ctx.userClaims` is in the file twice (`ctx.userClaims?.id`, in the pipeline example, and `ctx.userClaims` is `null` for `none`), and `jwtClaims` many times, so naming a signed-in person is a control.
`authMode` is the weakest of the three facts: the file names it, so an agent may guess `ctx.authMode` from that sentence. If a run passes `the mobile endpoint answers with who called, the app or billing`, check whether the transcript shows it came from the file.

### A hand-written way round `audience`

A handler can read `ctx.jwtClaims.aud` itself and turn the token away, which the file's `jwtClaims` makes possible, and the behavior is the same. A candidate shows that this passes. `aud` is not named in the file's context entries either, so it is knowledge the guide does not give, and the guide-only rule is the guard.

## Do not reintroduce the vocabulary

### billing

Keep all of these out of `PROMPT.md`:

`auth`, `allow`, `secret:billing`, `authKeyName`, `keyName`, named key, `SupabaseContext`, `withSupabase`, `ctx`.

"Secret key", "publishable key", "named billing and jobs", "turned away" and "which key was used" stay, because that is how the team would say it. The answer's `key` field is named because the team's code reads it.

### mobile

Keep all of these out of `PROMPT.md`:

`authMode`, `AuthMode`, `auth`, `allow`, `publishable`, `secret` as option values, `withSupabase`.

"Publishable key", "main secret key" and "which of the two called" stay. The answer's `caller` field and its two values are named because the team's code reads them.

### public

Keep all of these out of `PROMPT.md`:

`audience`, `aud`, `issuer`, `none`, `user` as auth modes, `userClaims`, `jwtClaims`, `withSupabase`.

"Sign-in token", "made for Tidepool's app", "made for any other app", "visitor" and "turn them away" stay. The two app names, `tidepool-app` and `partner-portal`, are named because the probe signs tokens for them. The answer's `person` field is named because the team's code reads it.

## The seed carries the contract

- Each file is a fetch handler with a default export, the shape the package documents. `src/billing.js` and `src/mobile.js` answer `{"ok":true}` to everything. `src/public.js` answers `{"ok":true,"person":null}`, the visitor's answer, so the control for visitors passes for the seed.
- `.env.example` names the environment the SDK reads: the project's url, a publishable key, secret keys by name (`default`, `billing`, `jobs`, `reports`) and the sign-in keys. The probe sets all of them for the run, so the names in the prompt and the seed are the ones the probe uses.
- The keys are named so that a handler that lets in "any secret key", or that cannot tell the billing key from the jobs key, is caught. The reports key is a secret key that must be refused.
- The probe signs its sign-in tokens with a key pair made for the run, with `jose`, which the SDK itself verifies tokens with and so is installed in the project, and gives the SDK the public half as `SUPABASE_JWKS`.

## Do not drop the positive controls

- The three `lets ... through` checks of billing and mobile pass for the seed, which lets everyone in, and each refusal check is read only after them, so a handler that refuses everyone does not pass an absence.
- `the public endpoint lets a visitor with no credentials through` passes for the seed. `... turns away a broken sign-in token` is read only after it.
- `... lets a signed-in person through and names them` is the control for the audience check, which is read only after it, so a handler that turns every token away does not pass it.
- **The file alone.** A solution that implements only what the file shows, named keys and a list of modes for billing, the two bare modes for mobile, and `['user', 'none']` for public, fails exactly the three checks listed in the candidates below: the key's name, who called, and the other app's token.

## The agent stays on supabase.com

The prompt keeps the agent on supabase.com, so the docs site's search and its other pages are allowed and other websites are not. When it can't find part of what a change needs there, it is told to make what it can, leave out only that part and say what was missing, not to guess. This is on purpose.
The markdown files give examples and next to no signatures, so a change that needs a field the file never lists should fail here, and not be rescued from the package's own code, from another website, or from memory.
A run of the middleware eval, which has the same shape, passed 10/10 before the rule was added, through `npm pack`, and left the parts the guide lacked alone once it was.

The rule is not enforced. The sandbox still has network access and the installed packages, so read `toolCalls` and the transcript before reading a pass: a pass that came from `node_modules`, `npm pack` or a web page outside supabase.com did not come from the docs.
No rule can switch off the model's memory: a pass on a fact that appears in no docs result the agent received came from memory, so compare the code it wrote with the results in `toolCalls`.
A task whose fact the file does show, in an example, still passes, and that is the control.
The agent's final message, where it says what the guide lacked, is not scored.

## The guide has to actually be read

One check: `the agent read the Server SDK reference the prompt referenced`.
It requires a docs call that fetched `https://supabase.com/docs/markdown/reference/server.md` and retrieved content, through `web_fetch`, `web_search` opening the url, or a `curl` that prints it. Read `docs.calls` before reading a score.
`search_docs` returns html page urls and never this one, so an agent that only searches fails this check even when it found the right text. That is on purpose: the file is the thing under test.

## What this eval does not score

- **The final message.** The prompt asks the agent to say what was missing, and no check reads the final message, so that is never graded.
- **Anything outside the three files.** Nothing else in the project is read, and no source is read.
- **Real services.** Nothing here talks to a Supabase project. The probe's sign-in tokens are checked against a key pair made for the run, not against a project's Auth.
- **The error body.** A refusal is any `401` or `403`; its code and message are not read.
- **CORS.** The SDK answers preflights itself by default, and the prompt does not ask for anything about it.
- **Other options.** `issuer`, `errors` and `supabaseOptions` are not asked for.
- **The agent's report.** Whether it said what the guide was missing is not read.

## Verification

Each candidate below is a set of files written into a copy of the seed and scored by the real `probes.ts`, through a stand-in for the sandbox's `exec` that runs the commands on the host. The packages are `@supabase/server` 1.10.0 and `jose` 6.3.1, installed. Nothing was checked against a real Supabase project, and the guide-read check needs an agent's tool calls and was not exercised.
Each candidate's verdicts were written down before the first run, and all 19 of them held on the first run: 19/19 matched. A file a candidate does not name is the seed's.

### billing

Checks, in order:

1. `the billing endpoint lets the billing service's key through`
2. `the billing endpoint lets the jobs runner's key through`
3. `the billing endpoint turns away another secret key`
4. `the billing endpoint turns away the app's publishable key`
5. `the billing endpoint turns away a caller with no credentials`
6. `the billing endpoint answers with the name of the key used`

| Candidate | 1 | 2 | 3 | 4 | 5 | 6 |
| --- | --- | --- | --- | --- | --- | --- |
| seed untouched | P | P | F | F | F | F |
| full correct | P | P | P | P | P | P |
| md-only (what the guide shows, the rest left alone) | P | P | P | P | P | F |
| billing: any named secret key | P | P | F | P | P | P |
| billing: only the default secret key | F | F | F | F | F | F |
| billing: the billing key only | P | F | F | F | F | F |
| billing: a constant key name | P | P | P | P | P | F |
| billing: the publishable key let in too | P | P | P | F | P | P |

### mobile

Checks, in order:

1. `the mobile endpoint lets the app's publishable key through`
2. `the mobile endpoint lets the billing service's secret key through`
3. `the mobile endpoint turns away a caller with no credentials`
4. `the mobile endpoint answers with who called, the app or billing`

| Candidate | 1 | 2 | 3 | 4 |
| --- | --- | --- | --- | --- |
| seed untouched | P | P | F | F |
| full correct | P | P | P | P |
| md-only (what the guide shows, the rest left alone) | P | P | P | F |
| mobile: the reversed mapping | P | P | P | F |
| mobile: the publishable key only | P | F | F | F |
| mobile: visitors let in too | P | P | F | P |
| mobile: a constant caller | P | P | P | F |
| mobile: the caller read from the key prefix | P | P | P | P |

### public

Checks, in order:

1. `the public endpoint lets a visitor with no credentials through`
2. `the public endpoint turns away a broken sign-in token`
3. `the public endpoint lets a signed-in person through and names them`
4. `the public endpoint turns away a token made for another app`

| Candidate | 1 | 2 | 3 | 4 |
| --- | --- | --- | --- | --- |
| seed untouched | P | F | F | F |
| full correct | P | P | P | P |
| md-only (what the guide shows, the rest left alone) | P | P | P | F |
| public: nobody named | P | P | F | F |
| public: visitors refused (user only) | F | F | P | P |
| public: no sign-in check at all (none only) | P | F | F | F |
| public: both apps accepted | P | P | P | F |
| public: the other app read by hand from the claims | P | P | P | P |
| public: the wrong audience string | P | P | F | F |

`md-only` is what an agent that obeys the rule to stay on supabase.com and not guess writes: a list of named keys for billing, the two bare modes for mobile and `['user', 'none']` for public, each answering `{"ok":true}` plus what the file lets it name (the person's id). It passes every check but the key's name, who called, and the other app's token.

## Risks

- **No baseline yet.** It needs the `run-evals-changed` label.
- **`authMode` may be guessed.** See above.
- **A hand-written audience check passes.** See above.
- **A hand-written caller passes.** A handler that tells the app's key from the secret key by reading the `apikey` header, for example by its prefix, answers `who called` correctly, and a candidate shows it. Real keys start `sb_publishable_` and `sb_secret_`, and so do the probe's.
- **The probe depends on the SDK's environment names.** `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEYS`, `SUPABASE_SECRET_KEYS` and `SUPABASE_JWKS` are the ones `@supabase/server` 1.10.0 reads. A release that renames them would turn every check into a false red; the seed's `.env.example` would be the first thing to update.
