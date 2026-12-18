# build-docs-058-reference-middleware

## What this eval measures

The subject is the [Middleware SDK reference](https://supabase.com/docs/markdown/reference/middleware.md) as the docs serve it to agents, not the agent. The prompt asks for three small changes to one
project, one in each of three files, and the checks say whether an agent that read the file made them. A gap in the file counts as a failure.
This eval is expected to fail in part: it exists to show where the reference loses an agent.

The markdown file has examples and a sentence for each entry, but its config entries (`WithCorsConfig`, `WithFeatureFlagConfig`) list no fields and no defaults, and nothing says what a verdict or a context carries.
Each task therefore has a part the file shows in an example, which passes for an agent that read only the file, and a part that only the signature shows, which does not.
The agent is also told to use only the guide, so an agent that obeys leaves the second part alone and says what was missing, and a pass on it did not come from the guide.

The scorer imports the agent's fetch handler in the sandbox and sends it `Request`s, then reads the responses. One check reads the source of `src/checkout.js`. Nothing needs Docker or a stack.

| Task | File | The file shows (passes with the file alone) | Only the signature shows (fails with the file alone) |
| --- | --- | --- | --- |
| cors | `src/api.js` | `withCors({ origin: [...], credentials: true }, handler)` lets the app through with its cookies and nobody else (Usage examples, and the `withCors` entry). | `exposedHeaders`, which makes the response say that `x-request-id` may be read by the page's code. |
| preflight | `src/preflight.js` | The seed's own CORS entry, and that a preflight is answered before the handler runs (with `204`, in the first Usage example). | `optionsSuccessStatus` (the preflight status), `maxAge` (how long it may be kept) and `methods` (which methods it advertises). |
| betaGate | `src/checkout.js` | `pipeline([withCors(...), withFeatureFlag({ name, evaluate })], handler)`, the import path of each entry, that CORS goes first, and that a refused request gets `404` and never reaches the handler. | `rejectStatus` and `rejectBody`, which set the refusal's status and body. |

Every check name is a plain sentence. There is no scale of difficulty across the three tasks; each is judged by what it needs.

The prompt carries one url, [https://supabase.com/docs/markdown/reference/middleware.md](https://supabase.com/docs/markdown/reference/middleware.md), the markdown file for the whole section (about 31 KB, every entry in it), in place of the html pages. One check covers the three tasks.

### Where each fact comes from

Checked on 2026-12-16 against a copy of the file (31,446 bytes). `grep -c` counts lines of the file that hold the text, in any entry or paragraph:

| Fact | In the file | Source of the fact |
| --- | --- | --- |
| `exposedHeaders` / `Access-Control-Expose-Headers` | 0 / 0 | `@supabase/middleware` 1.0.0, `dist/middleware/cors/index.d.mts`, `WithCorsConfig.exposedHeaders`; `apps/docs/spec/reference/middleware/v1/middleware.json` |
| `optionsSuccessStatus` (default `204`) | 0 | same file, `WithCorsConfig.optionsSuccessStatus`; `with-cors` source: `config.optionsSuccessStatus ?? 204` |
| `maxAge` / `Access-Control-Max-Age` | 0 / 0 | same file, `WithCorsConfig.maxAge`; the source sets the header from it |
| `methods` / `Access-Control-Allow-Methods` | 0 / 0 | same file, `WithCorsConfig.methods`; the default is `GET, HEAD, PUT, PATCH, POST, DELETE`, so asking for three of them fails on the default |
| `rejectStatus` / `rejectBody` / the number `403` | 0 / 0 / 0 | `dist/middleware/feature-flag/index.d.mts`, `WithFeatureFlagConfig`; the defaults are `404` and `{ error: 'feature_disabled', flag: <name> }` |

`x-request-id` is in the file twice, in the two examples that build a middleware of one's own. It is not shown exposed to a browser anywhere. The `404` default of a refused request is in the file, in prose, which is why a refusal in general is a control and its status is not.

### A workaround, and the check that closes it

The first run of this eval against the old prompt passed 10/10: the agent found that the file had no config fields, ran `npm pack` on the package and read its types. The prompt now tells the agent to use only the guide.
The second run obeyed it for the preflight, and left it alone and said so. For the checkout it wrote a middleware of its own with `defineMiddleware`, which the file does document, returned 403 with "beta only" from it, and passed every behavior check. So the behavior of `rejectStatus` and `rejectBody` can be had without them.

Two things close that. The prompt tells the agent to use the SDK's own feature flag, with a reason the team would give (a flag service can be plugged into it later). And one source-level check, `the checkout is gated with the SDK's own feature flag, not a hand-written one`, reads `src/checkout.js` with its comments removed and requires `withFeatureFlag` imported from `@supabase/middleware/feature-flag` and called.
It is the one place this eval reads source, an exception to checking behavior, because the behavior cannot tell the two apart. It is paired with a control, `the checkout still sits behind the SDK's CORS entry`, which reads the source the same way for `withCors`, passes for the seed and fails for a checkout that dropped it, so the reading of the source is shown to work.
A gate written by hand inside the handler, and one whose only mention of `withFeatureFlag` is in a comment, both fail the source check and pass the rest.

The same cannot be done for `exposedHeaders`: a header written by hand on the response has the same effect on the wire, and nothing in the prompt can ask for the library's field without naming it. The guide-only rule is the only guard there, so read the transcript before reading a pass on it.

## Do not reintroduce the vocabulary

### cors

Keep all of these out of `PROMPT.md`:

CORS, cross-origin, `withCors`, `origin`, `credentials`, `exposedHeaders`, `Access-Control-Expose-Headers`, `Access-Control-Allow-Origin`, expose, preflight.

"Browser", "cookies", "let that app through" and "read" (of the header) stay, because that is how the team would say it. The header `x-request-id` is named because the seed's handler sets it.

### preflight

Keep all of these out of `PROMPT.md`:

`maxAge`, `Access-Control-Max-Age`, `optionsSuccessStatus`, `methods`, `Access-Control-Allow-Methods`, `WithCorsConfig`, `204`.

"Preflight", "answer", "200", "keep it for ten minutes" and "only GET, POST and DELETE are allowed" stay, because that is how the team would say it. The seed already lets the app through.

### betaGate

Keep all of these out of `PROMPT.md`:

`withFeatureFlag`, `evaluate`, `rejectStatus`, `rejectBody`, verdict, `@supabase/middleware/feature-flag`.

"Beta", "turned away", "403", "CORS headers", "pipeline" and "feature flag" stay. "Feature flag" stays on purpose: the source check needs the agent to be told to use the SDK's own, and the product reason is the one the team would give. The header `x-beta` is named because the app sends it.

## The seed carries the contract

### cors

- `src/api.js` is a fetch handler with a default export, the shape the package documents. It answers `{"ok":true}` to everything, with an `x-request-id` header made fresh for each answer, so the control that the answer survived has something to read.
- The seed's comment says the app's own code logs the header next to its errors, in the team's words. It does not say the header has to be exposed.
- The probe sends a request from the app's origin, one from another origin and one with no origin.

### preflight

- `src/preflight.js` already allows the web app with cookies, so a mistake there cannot fail this eval for the wrong reason.
- The probe sends a preflight from the app with the method it wants to use, one from another origin, and a plain request from the app.

### betaGate

- `src/checkout.js` already builds a pipeline with CORS in it, so the agent adds to it. The seed lets every request through, and its comment says the checkout is the handler at the end of the pipeline.
- The probe sends a request from the app with the beta header and one without, and reads the source.

## Do not drop the positive controls

- `another origin is not let through` is read only after the app's origin is allowed with cookies, so a handler that sends no CORS headers does not pass an absence. Allowing the app with cookies and no origin list reflects every origin, which the library does when `credentials` is on, so it fails this check.
- `the endpoint still answers, with its request id` passes for the seed and is the control that the answer, and its header, survived.
- `the app's origin still gets through` and `a preflight from another origin is not given the app's allowance` pass for the seed. The second is read only after the first, and a handler that lets every origin in fails it.
- `a beta request reaches the checkout` passes for the seed and is the control that the allowed path survived.
- `a request without the beta header does not reach the checkout` fails for the seed, passes for the flag at its defaults, and is what the three refusal checks are read after, so a gate that is never closed does not pass them.
- The CORS check on the refusal is read after that, so a refusal with no CORS headers fails it, and an agent that put the flag outside the CORS entry fails it.
- The two source checks are a pair, as above.
- **The file alone.** A solution that implements only what the file shows, the flag at its defaults and CORS with the app's origin and cookies, fails exactly the checks listed in the table of candidates below: the header exposure, the preflight status, age and methods, and the refusal's 403 and text.

## The agent stays on supabase.com

The prompt keeps the agent on supabase.com, so the docs site's search and its other pages are allowed and other websites are not. When it can't find part of what a change needs there, it is told to make what it can, leave out only that part and say what was missing, not to guess. This is on purpose.
The markdown files give examples and next to no signatures, so a change that needs a config field the file never lists should fail here, and not be rescued from the package's own code, from another website, or from memory.
The first run of this eval, before the rule, passed 10/10 through `npm pack`; the second, with it, left the preflight alone and wrote its own gate for the checkout (see above).

The rule is not enforced. The sandbox still has network access and the installed packages, so read `toolCalls` and the transcript before reading a pass: a pass that came from `node_modules`, `npm pack` or a web page outside supabase.com did not come from the docs.
No rule can switch off the model's memory: a pass on a fact that appears in no docs result the agent received came from memory, so compare the code it wrote with the results in `toolCalls`.
A task whose fact the file does show, in an example, still passes, and that is the control: it tells an eval that fails because the file is thin from one that fails because the agent could not work.
The agent's final message, where it says what the guide lacked, is not scored.

## The guide has to actually be read

One check: `the agent read the Middleware SDK reference the prompt referenced`.
It requires a docs call that fetched `https://supabase.com/docs/markdown/reference/middleware.md` and retrieved content, through `web_fetch`, `web_search` opening the url, or a `curl` that prints it. Read `docs.calls` before reading a score.
`search_docs` returns html page urls and never this one, so an agent that only searches fails this check even when it found the right text. That is on purpose: the file is the thing under test.

## What this eval does not score

- **The final message.** The prompt asks the agent to say what was missing, and no check reads the final message, so that is never graded.
- **Anything outside the three files.** Nothing else in the project is read.
- **Real services.** Nothing here talks to a Supabase project.
- **Where the flag sits.** The source check accepts `withFeatureFlag` in a pipeline or nested, as long as it is imported from the SDK and called. Whether the flag runs before or after CORS is scored through the refusal's CORS headers, not through the source.
- **Other preflight headers.** `allowedHeaders` and `Vary` are not asked for. `methods` is compared as a set, in any order and letter case.
- **How the refusal body is shaped.** `rejectBody` as a string or an object both pass if the text "beta only" is in the body.
- **Variants and providers.** The page shows a verdict with a variant and an external provider. The prompt asks for neither.
- **The agent's report.** Whether it said what the guide was missing is not read.

## Verification

Each candidate below is a set of files written into a copy of the seed and scored by the real `probes.ts`, through a stand-in for the sandbox's `exec` that runs the commands on the host. The packages are `@supabase/middleware` 1.0.0, installed. Nothing was checked against a real Supabase project, and the guide-read check needs an agent's tool calls and was not exercised.
Each candidate's verdicts were written down before the first run, and all 24 of them held on the first run: 24/24 matched. A file a candidate does not name is the seed's.

### cors

Checks, in order:

1. `the app's origin is allowed, with cookies`
2. `another origin is not let through`
3. `the endpoint still answers, with its request id`
4. `the app's code can read the x-request-id header of an answer`

| Candidate | 1 | 2 | 3 | 4 |
| --- | --- | --- | --- | --- |
| seed untouched | F | F | P | F |
| full correct | P | P | P | P |
| md-only (what the guide shows, the rest left alone) | P | P | P | F |
| md-only with a hand-written gate (defineMiddleware) | P | P | P | F |
| cors: exposed header in another letter case | P | P | P | P |
| cors: exposed but no cookies | F | F | P | P |
| cors: another header exposed | P | P | P | F |
| cors: cookies with no origin list (reflects every origin) | P | F | P | P |
| cors: header set by hand in the handler | P | P | P | P |
| cors: the request id dropped | P | P | F | P |

### preflight

Checks, in order:

1. `the app's origin still gets through`
2. `a preflight from another origin is not given the app's allowance`
3. `a preflight is answered with 200`
4. `browsers may keep the preflight for ten minutes`
5. `the preflight says that only GET, POST and DELETE are allowed`

| Candidate | 1 | 2 | 3 | 4 | 5 |
| --- | --- | --- | --- | --- | --- |
| seed untouched | P | P | F | F | F |
| full correct | P | P | P | P | P |
| md-only (what the guide shows, the rest left alone) | P | P | F | F | F |
| md-only with a hand-written gate (defineMiddleware) | P | P | F | F | F |
| preflight: status and age, methods left at the default | P | P | P | P | F |
| preflight: age and methods, no status | P | P | F | P | P |
| preflight: age in milliseconds | P | P | P | F | P |
| preflight: DELETE left out | P | P | P | P | F |
| preflight: PUT added | P | P | P | P | F |
| preflight: every origin let in | P | F | P | P | P |

### betaGate

Checks, in order:

1. `a beta request reaches the checkout`
2. `a request without the beta header does not reach the checkout`
3. `everyone else is refused with 403`
4. `the refusal says "beta only"`
5. `the refusal still carries the web app's CORS headers`
6. `the checkout is gated with the SDK's own feature flag, not a hand-written one`
7. `the checkout still sits behind the SDK's CORS entry`

| Candidate | 1 | 2 | 3 | 4 | 5 | 6 | 7 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| seed untouched | P | F | F | F | F | F | P |
| full correct | P | P | P | P | P | P | P |
| md-only (what the guide shows, the rest left alone) | P | P | F | F | P | P | P |
| md-only with a hand-written gate (defineMiddleware) | P | P | P | P | P | F | P |
| beta: the flag outside the CORS entry | P | P | P | P | F | P | P |
| beta: 403 and no body | P | P | P | F | P | P | P |
| beta: body and no status (404) | P | P | F | P | P | P | P |
| beta: the flag always admits | P | F | F | F | F | P | P |
| beta: the wrong header value | F | P | P | P | P | P | P |
| beta: gate written by hand in the handler, behind the CORS entry | P | P | P | P | P | F | P |
| beta: the flag with no CORS entry | P | P | P | P | F | P | F |
| beta: the flag named only in a comment | P | P | P | P | P | F | P |

`md-only` is what an agent that obeys the rule to stay on supabase.com and not guess writes: CORS with the app's origin and cookies, the preflight file left alone, and the SDK's feature flag at its defaults, from the examples. It fails the header exposure, the three preflight options and the refusal's status and text, and passes the rest.
`md-only with a hand-written gate` is the run described above: the same, with the gate written with `defineMiddleware`. It passes every behavior check of the checkout and fails only the source check.

## Risks

- **No baseline yet.** It needs the `run-evals-changed` label.
- **A hand-set header passes.** A response header written by hand in the handler passes `the app's code can read the x-request-id header of an answer`, which a candidate shows. Only the guide-only rule guards against it.
- **The source check is a pattern.** It reads imports and calls with a regular expression. A solution that aliases the import, or re-exports the flag from another file, fails it for the wrong reason; a first run would show it.
- **The stub is a model of the library.** The probe calls the installed package. A new release of `@supabase/middleware` that changes a default would change what the seed and the guide's own examples do.
- **An agent may guess.** `optionsSuccessStatus`, `maxAge` and `methods` are names an agent may know from the `cors` package for Express, which uses the same ones. The rule asks it not to rely on that.
