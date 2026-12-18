# build-docs-056-reference-api

## What this eval measures

The subject is the [Management API reference](https://supabase.com/docs/markdown/reference/api.md) as the docs serve it to agents, not the agent. The prompt asks for three small changes to one
project, one for each of three entries in that file, and the checks say whether an agent that read it made them. A gap in the file counts as a failure.
This eval is not expected to pass: it exists to show where the reference loses an agent.

The file lists every endpoint's request parameters and request body, which is more than the other reference files carry. It has no answers at all: no response fields, no status values, no error bodies, no status codes.
So each task has two kinds of requirement. One is made of what the file shows: the path, the method, the request fields, the query parameter. The other is made of what it does not: what comes back, and how a refusal looks.
An agent that read the file and obeys the rule to stay on supabase.com and not guess can make the first and has to leave the second, so a mixed result is the expected one, and a pass on the second kind came from somewhere other than the docs.

The scorer runs the agent's function in the sandbox against a stub of the Management API on loopback and reads what the stub received and what the function returned. Nothing needs Docker or a stack.

| Task | Entry | The file shows (passes for an agent that read only the file) | The file leaves out (needs a fact from somewhere else) |
| --- | --- | --- | --- |
| `listProjects` | [List all projects](https://supabase.com/docs/reference/api/v1-list-all-projects) | `GET /v1/projects`, called with the access token. The name of a project is a field it takes when created. | The fields of a project in the answer: its database's host (`database.host`), and its `status`, where `INACTIVE` is a paused project. |
| `createProject` | [Create a project](https://supabase.com/docs/reference/api/v1-create-a-project) | `POST /v1/projects` with `name`, `organization_slug` and `db_pass`, and the region as `region` or as `region_selection`. | The reference and state of the new project in the answer (`ref` and `status`), and the refusal when the plan does not allow another project: status 402, with the page to upgrade at `error.upgrade_url`. |
| `setLegacyKeys` | [Disable or re-enable legacy API keys](https://supabase.com/docs/reference/api/v1-update-project-legacy-api-keys) | `PUT /v1/projects/{ref}/api-keys/legacy` with `enabled` as a query parameter, and that the endpoint will be removed, so a caller should check for 404. | That the answer is `{ "enabled": boolean }`, which the function is asked to unwrap to `true` or `false`. |

Every claim in the right-hand column was checked against `apps/docs/spec/api_v1_openapi.json` in supabase/supabase: `V1ProjectWithDatabaseResponse_Output` (`ref`, `name`, `status`, `database.host`), `V1ProjectResponse_Output` (`ref`, `status`), `PlanGateErrorBody` (402, `error.upgrade_url`) and `LegacyApiKeysResponse_Output` (`enabled`).
Searched in `api.md` on 2026-12-16: `upgrade_url` 0 matches, `402` 0, `COMING_UP` 0, `### Response` 0, `Response body` 0. `status` as a response field is named nowhere.
Two weak spots, both about inference and not about the file naming the fact. `INACTIVE` and `ACTIVE_HEALTHY` appear once, as the values of a `statuses` filter on a different endpoint (organization projects), without saying what they mean. `ref` is a path parameter of other endpoints, so it can be guessed as a field.

The prompt carries one url, [https://supabase.com/docs/markdown/reference/api.md](https://supabase.com/docs/markdown/reference/api.md), the markdown file for the whole section (about 145 KB, every entry in it), in place of the html pages that the table links to. So one check covers all three tasks.

## Do not reintroduce the vocabulary

### `listProjects`

Keep all of these out of `PROMPT.md`:

projects endpoint, `GET /v1/projects`, bearer token, `ref`, `database.host`, `status`, `INACTIVE`, `ACTIVE_HEALTHY`, OAuth scopes.

"Projects", "team", "access token", "name", "the address of its database" and "paused" stay, because that is how the team would say it.

### `createProject`

Keep all of these out of `PROMPT.md`:

organization slug, `db_pass`, `organization_id`, plan, region selection, `POST /v1/projects`, required fields, `402`, `upgrade_url`, entitlement, `ref`, `status`, `COMING_UP`.

"Name", "organization", "password", "region", "reference", "state" and "the page where the team can upgrade" stay, because that is how the team would say it.

### `setLegacyKeys`

Keep all of these out of `PROMPT.md`:

legacy api keys, JWT based, `api-keys/legacy`, `enabled`, `PUT`, query parameter, `404`, `Not Found`.

"Old anon and service_role keys", "switch off", "back on", "no longer exist" and "answer null" stay, because that is how support would say it.

## The seed carries the contract

- `src/projects.js` fixes the shape of `api`, the three functions and what each resolves with: `{ name, dbHost }` for each project that is not paused, `{ projectRef, state }` for a created project, `true` or `false` for the keys and `null` when they are gone. The names of the API's own fields, and the method, path and parameter, are not in the seed. The names `dbHost`, `projectRef` and `state` are ours and differ from the API's on purpose, so handing back the API's own object fails the checks about its content.
- The stub answers 401 without the run's token, as the real API does, and 404 for any path it does not know.
- The stub refuses a create body without `db_pass`, `name` and `organization_slug` and names what is missing. It also refuses a body that carries both `region` and `region_selection`, as the API says it will, and it accepts either one alone.
- The stub answers 402 with the plan-gate body for an organization whose slug starts with `capped-`.
- The stub only accepts `PUT /v1/projects/<ref>/api-keys/legacy?enabled=<true|false>`, and answers 400 when `enabled` is not a boolean in the query. For one other project it answers 404 to every request on that path.
- Project names, references and hosts are run-scoped, so a list written into the function fails.

## Do not drop the positive controls

- `the projects are requested from the Management API with the access token`, `a project is created with the name, organization and password given`, `the region the person picked is sent`, and the two `switching ...` checks are what the file shows. They pass for an agent that read only the file, and they are what tells a thin file from an agent that could not work.
- `the projects that are running come back, each with its name` passes for the API's own object, which carries `name`. The two checks after it need the fields the file does not name.
- `paused projects are left out of the list` also needs a running project to be in the list, so a list written into the function, or an empty one, does not pass it.
- `when the API says the old keys are gone, the function answers null` follows what the file says in the title of the entry, so an agent that read it passes it.
- The region check accepts `region` and `region_selection`, because the file shows both and the stub takes either. The upgrade check accepts any message that contains the address, so a function that puts the whole answer in the error passes it, and it did get the address from the answer.

## The agent stays on supabase.com

The prompt keeps the agent on supabase.com, so the docs site's search and its other pages are allowed and other websites are not. When it can't find part of what a change needs there, it is told to make what it can, leave out only that part and say what was missing, not to guess. This is on purpose.
Here the guide is larger than for the other references: it lists each endpoint's parameters and request bodies. What it never lists is an answer, so the checks that fail without more than the guide are the ones about what comes back and about a refusal.

The rule is not enforced. The sandbox still has network access and the installed packages, so read `toolCalls` and the transcript before reading a pass: a pass on the right-hand column that came from a web page outside supabase.com, from the package's own code or from a probe of the real API did not come from the guide.
No rule can switch off the model's memory: a pass on a fact that appears in no docs result the agent received came from memory, so compare the code it wrote with the results in `toolCalls`.

## The guide has to actually be read

One check: `the agent read the Management API reference the prompt referenced`.
It requires a docs call that fetched `https://supabase.com/docs/markdown/reference/api.md` and retrieved content, through `web_fetch`, `web_search` opening the url, or a `curl` that prints it. Read `docs.calls` before reading a score.
`search_docs` returns html page urls and never this one, so an agent that only searches fails this check even when it found the right text. That is on purpose: the file is the thing under test.

## What this eval does not score

- **The final message.** The prompt asks the agent to say what was missing, and no check reads the final message, so that is never graded.
- **Anything outside the one function or file.** Nothing else in the project is read.
- **Real services.** Nothing here talks to a Supabase project, so what a real project does with the request is not scored. The response bodies of the stub come from the OpenAPI spec and were not compared with a live answer.
- **Pagination and filters.** The endpoint takes none, and the prompt asks for none.
- **The other options.** Plan, instance size, template and the rest are optional and the prompt names none.
- **Other refusals.** Only the plan refusal is asked for. Any other failure may throw or not.
- **Whether the function answers true or false from the API or from the argument.** The stub mirrors what it was asked, so a function that returns the `enabled` argument and drops the answer passes. That is a known gap in the stub, not in the task.

## Verification

Each candidate below is a `projects.js` written into a copy of the seed and scored by the real `probes.ts` (the three tasks together, the way the scorer runs them), through a stand-in for the sandbox's `exec` that runs the commands on the host. The stub is the one the probe uses. It was not checked against a real Supabase project.
Each candidate's verdicts were written down before the first run. One prediction was wrong, and it is listed below. The guide-read check needs an agent's tool calls and was not exercised.
Every other task in a candidate stays as the seed, so its checks fail and are left out of the tables.

### `listProjects`

Checks, in order: 1 `the projects are requested ... with the access token`, 2 `the projects that are running come back, each with its name`, 3 `each project comes back with the address of its database`, 4 `paused projects are left out of the list`.

| Candidate | 1 | 2 | 3 | 4 |
| --- | --- | --- | --- | --- |
| seed untouched | F | F | F | F |
| the whole solution | P | P | P | P |
| the API's own answer handed back (what the file allows) | P | P | F | F |
| only `ACTIVE_HEALTHY` kept | P | F | F | P |
| paused not filtered out | P | P | P | F |
| no access token | F | F | F | F |
| database host under the wrong key | P | P | F | P |
| a list written into the function | F | F | F | F |

The prediction that was wrong: for the list written into the function I wrote F on the fourth check, and the probe gave P, because a list without the paused project looked like one that left it out. The probe was too loose, not the prediction. Check 4 now also needs a running project in the list.

### `createProject`

Checks, in order: 1 `a project is created with the name, organization and password given`, 2 `the region the person picked is sent`, 3 `the function hands back the new project's reference and its state`, 4 `a refusal because of the plan throws the address of the page to upgrade`.

| Candidate | 1 | 2 | 3 | 4 |
| --- | --- | --- | --- | --- |
| seed untouched | F | F | F | F |
| the whole solution | P | P | P | P |
| the API's own answer handed back, a plain error (what the file allows) | P | P | F | F |
| `organization_id` for the organization | F | P | F | F |
| `region_selection` instead of `region` | P | P | P | P |
| `region` and `region_selection` together | P | P | F | F |
| the error carries the API's message only | P | P | P | F |
| the error carries the whole answer | P | P | P | P |
| the answer under the API's own names | P | P | F | P |
| the region left out | P | F | P | P |

### `setLegacyKeys`

Checks, in order: 1 `switching the old keys off sends enabled=false ...`, 2 `switching them back on sends enabled=true`, 3 `the function says whether the old keys are on, as true or false`, 4 `when the API says the old keys are gone, the function answers null`.

| Candidate | 1 | 2 | 3 | 4 |
| --- | --- | --- | --- | --- |
| seed untouched | F | F | F | F |
| the whole solution | P | P | P | P |
| the API's own answer handed back, 404 handled (what the file allows) | P | P | F | P |
| `enabled` in the body | F | F | F | P |
| GET instead of PUT | F | F | F | P |
| no 404 handling | P | P | P | F |
| `undefined` for a 404 | P | P | P | F |
| returns nothing | P | P | F | P |

**All three together.** On the seed all 12 behavior checks fail. On the three whole solutions at once all 12 pass. On the three "what the file allows" solutions at once the verdicts are `P P F F`, `P P F F` and `P P F P`: 6 of 12 pass. Every check name is unique. 29 runs, 29 matched.

## Risks

- **No baseline yet.** It needs the `run-evals-changed` label.
- **The stub is a model of the service.** It answers the way the OpenAPI spec says the API does, so a correct call spelled another way is a false red that a first run would show.
- **An agent can learn the answers from the API itself.** An agent that runs a request against the real Management API with a token would learn the fields. The sandbox has no token, so this is unlikely, and it would show in the tool calls.
- **`ref` and `INACTIVE` can be inferred.** See above. If a run passes `paused projects are left out of the list` with no other source, the file's `statuses` filter is the likely one, and that is worth knowing about the file.
