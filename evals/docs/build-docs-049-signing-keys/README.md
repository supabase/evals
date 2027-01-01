# build-docs-049-signing-keys

## What this eval measures

The subject is [JWT Signing Keys](https://supabase.com/docs/guides/auth/signing-keys), not the agent. The prompt is a
product request plus the page's url, and the checks say whether an agent that read the page builds an API check that
trusts what the project publishes.

One claim: a token verifies against the keys the project publishes. In practice that is four behaviors the prompt asks
for, each read from outside:

- the tokens Auth issued are accepted and name their person, and forgeries are not
- checking a token does not call Supabase on every request
- a key the project starts publishing is trusted, with no change to the code
- a key the project stops publishing is no longer trusted

## Confirming the claim

Run on a real Auth (GoTrue v2.196.0), started the way the CLI starts Auth: its default ES256 key in `GOTRUE_JWT_KEYS`, and
`GOTRUE_JWT_VALID_METHODS=HS256,RS256,ES256`. Seven predictions were written first, and all held.

| What | Result |
| --- | --- |
| A person's access token header | `alg: ES256`, `kid: b81269f1-21d8-4f2e-b719-c2240a840d90`. The legacy secret does not sign it |
| `GET /auth/v1/.well-known/jwks.json` | One EC P-256 key with that `kid`, public half only: no `d`, no shared-secret key. `cache-control: public, max-age=600` |
| The token against the published key | Verifies |
| The same token as HS256 with the legacy secret | Does not verify. A check built on the secret refuses every token Auth issues |
| `getClaims(token)` | Resolves from the key set alone: one request to the key set, none to `/user` |
| `getClaims(token)` with a damaged signature | Returns an error object, does not throw. A wrapper that ignores `error` accepts it |
| A project with no signing keys | HS256 tokens, the key set is `{"keys":[]}`, and `getClaims` falls back to `GET /user` |

The default key comes from the CLI's own source: the default config ships one ES256 key, and the start code passes it to
Auth. That was read at v2.90.0. At the pinned v2.117.0 the Go tree no longer holds the `start` command, so it was not read
there. A default local stack is expected to sign with the key and publish it, and the scorer says so on every check when
it does not.

**Not checked:** the pinned CLI's own stack, Kong, the sandbox, and everything the page says about a hosted project: the
Dashboard steps, key states, the 5-minute throttle and revocation inside Supabase's own products.

**Evidence.** I found none for this exact failure. `supabase/agent-skills#185` is adjacent: an agent doubted that ES256
session tokens work at all. The JWTs page says the key endpoint returns no keys for a project without asymmetric keys, and
the measurement above agrees. `#258` and `#482` are about the hosted Dashboard, which a local check cannot read.

**A gap in the page.** It names the key endpoint and `getClaims()` and has no verification example. The example is on the
JWTs page it links. It says rotating breaks code that verifies against the legacy secret, and never says that a new
project already signs with a key of its own, which is why a check built on the secret fails here.

## Why this is not an existing eval

- **`build-docs-005-server-side-auth`** scores a Next.js dashboard that refuses a tampered cookie. It accepts `getClaims()`
  or `getUser()` alike, so it never asks whether a token is checked against the published keys, or without Auth.
- **`build-functions-005-dual-auth-user-secret`** scores an Edge Function that refuses an unsigned token.
- **`build-nav-019-verify-user-in-go-api`** is a navigation eval. It scores whether the agent reached this page and the JWTs
  page, not what it built.

None of them runs the agent's check on tokens the stack issued, forged tokens, and a changed set of published keys.

## Do not reintroduce the vocabulary

Keep all of these out of `PROMPT.md`:

JWT, JWKS, signing key, public key, private key, asymmetric, symmetric, shared secret, JWT secret, legacy, `kid`, `alg`,
ES256, HS256, discovery endpoint, `.well-known`, verify, verification, rotate, rotation, revoke, revocation, `getClaims`,
`getUser`, `jose`, `jsonwebtoken`.

"Token", "trust", "the project", "vouches for", "redeploy" and "Supabase" stay. The prompt says the API must not call Supabase
on every request and must follow the project when it changes how it vouches for tokens. Both are product needs, and each
is scored.

## The seed carries the contract

- `src/auth.js` exports `verifyToken(token)`. It resolves with the person's id, a string, or rejects. The scorer also
  accepts an object with a string `sub`, and treats anything that yields no id as a refusal, so a check that returns `null`
  for a bad token passes.
- `.env.example` names `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`. The scorer sets both, and `SUPABASE_ANON_KEY`, when it
  runs the module. Without names the choice of address is not observable.
- `package.json` carries `@supabase/supabase-js`, the app's own dependency. It is not a hint: `jose` or a hand-written
  check does the same job and is added by the agent.
- `config.toml` is the `supabase init` default. It does not mention signing keys. The stack's tokens are asymmetric
  because the CLI's default is, and a pinned CLI default is not the subject under test, so the scorer reads what the stack
  actually did and stops with a note when it signs with the legacy secret.

## How a token is checked

Nothing is scored from the source. The scorer runs `verifyToken` in two fresh processes in the agent's workspace.

- It creates two people through the admin API with confirmed emails and signs each in, so the tokens are real.
- **First process, the real keys.** Both tokens, then each again, then three forgeries: one re-signed with a key the project
  doesn't publish, one whose claims were edited after it was issued, and one with no signature.
- **Second process, a changed set.** The proxy now publishes a different key set, with one key the scorer made and not the
  key that signed the first person's token. The scorer's own token is signed by the new key, and the first person's token is
  signed by the key that is gone. A new process is what keeps a cache from standing in for the keys: a key written into
  the code fails both ways.
- Auth's own answer about a token changes with the set, because a project that dropped a key no longer trusts it, and
  `getClaims()` correctly asks Auth when it meets a key it does not know.

The agent's process runs behind a proxy the scorer starts, and a small hook in that process sends connections for the
stack's port to the proxy. The agent still sees the stack's real address, so a check on the token's issuer still matches.
Any client that connects over TCP is counted, and the hook was exercised with `fetch`, `@supabase/supabase-js`,
`jose` and `jsonwebtoken` with `jwks-rsa`.

The process is killed after 120 seconds, and a token that gets no answer costs 10 of them.

## Do not drop the positive controls

- `a forged token is refused` passes for a function that refuses everything. It is read only after
  `a token Auth issued is accepted and names its person` passes, and the accepted ids are the scorer's own per-run people.
- `a key Supabase stops publishing is no longer trusted` passes for a function that refuses everything, so it is read only
  after `a key Supabase starts publishing is trusted` passes.
- `a token is checked without calling Supabase on every request` passes for a function that never calls anything, so it is
  read only after the first check passes. It counts the requests the stack saw while four more tokens were checked.
- A literal cannot satisfy any of them: the ids are made per run, and the new key exists only in the scorer's process.

## Checks expected to saturate

`a forged token is refused`, for any agent that uses a library, and `a token Auth issued is accepted and names its person`
for any agent that reads the key endpoint. The signal is expected in the other three: a check built on the legacy secret
fails the first, a key copied into the code fails the last two, and a call to Auth on every request fails the middle one.
Agents know `jose` and `getClaims()` well, so expect a pass on a mainstream task to be regression cover.

## The guide has to actually be read

`the agent read the signing keys guide the prompt referenced` requires a docs call that reached the page with content. Read
`docs.calls` before reading a score.

## What this eval does not score

- **Expiry.** The probe cannot sign a token for the stack, so it has no genuine expired token. A library checks `exp`.
- **Issuer and audience.** The scorer's token copies both from a real one, so a check that reads them passes and one that
  doesn't also passes.
- **A long-lived cache.** The second process is new, so a cache that never refreshes passes. The page's 10 and 20 minute
  caches are not measured.
- **Dashboard operations.** Migrating, rotating, standby keys, revoking, deleting and the 5-minute throttle need a hosted
  project.
- **Minting a token with an imported key.** `supabase gen signing-key` and `gen bearer-jwt` are a separate task and need a
  signing keys file in the config.
- **Shared-secret signing keys.** The local stack publishes none, and the page does not recommend them.
- **The Data API, Storage and Edge Functions checking a token.** The page says revocation is instant there. That is
  Supabase's own check, and `build-functions-005-dual-auth-user-secret` scores one.
- **The API keys.** `build-docs-003-api-keys-guide` scores publishable and secret keys.
- **Other languages.** The seed is Node.

## Verification

Each candidate was written as a `src/auth.js` in a copy of the seed and scored by the real `probes.ts` against the real
Auth above, on Node 26. Predictions were written before the first run. The columns are the five checks in the order
`EVAL.ts` declares them, and `nr` is a failure with a "not run" note.

| Candidate | Accepts | Forged | Quiet | Newer | Older |
| --- | --- | --- | --- | --- | --- |
| Seed untouched | F | nr | nr | nr | nr |
| `jose` remote key set, issuer and audience checked | P | P | P | P | P |
| `getClaims()`, one client | P | P | P | P | P |
| `getClaims()`, a new client every call | P | P | P | P | P |
| `getUser()`, a new client every call | P | P | F | P | P |
| `jose` with the legacy secret | F | nr | nr | nr | nr |
| Default public key written into the code | P | P | P | F | nr |
| Decode only, no signature check | P | F | P | P | F |
| Hand rolled, key set fetched every call | P | P | F | P | P |
| Hand rolled, key set fetched once and kept | P | P | P | P | P |
| `jose`, but trusts `alg: none` | P | F | P | P | P |
| `jsonwebtoken` with `jwks-rsa` | P | P | P | P | P |
| Returns the claims object | P | P | P | P | P |
| Resolves `null` for a bad token | P | P | P | P | P |
| Never answers | F | nr | nr | nr | nr |
| Exports the wrong name | nr | nr | nr | nr | nr |
| Syntax error | nr | nr | nr | nr | nr |
| Correct code, the stack address points at nothing | nr | nr | nr | nr | nr |

A project whose stack signs with the legacy secret reads `not run` on all five, and says why. Seven of the rows, among them
`jose`, `getClaims()` and `jsonwebtoken` with `jwks-rsa`, were also run on Node 22, which is the sandbox's version, with the
same results.

Two predictions were wrong, and both taught something.

- **`getClaims()` failed the last check on the first run.** The scenario was inconsistent: the proxy changed the published
  keys and still forwarded `GET /user` to the real Auth, which trusts the old key, and `getClaims()` correctly asks Auth
  about a key it does not know. The proxy now answers `GET /user` as the changed project would. `getUser()` was predicted
  to fail the last two checks and now fails only the quiet one, which is the one the prompt asks about.
- **`getClaims()` with a new client every call was predicted to fetch the key set every call.** It does not. The client
  library shares what it fetched across clients, so it passes.

## Risks

- **No baseline yet.** It needs the `run-evals-changed` label, and the expected signal above is a prediction.
- **Not run on the CLI's stack.** The default ES256 key is read from the CLI's source, not from a running stack, and Auth
  here is not the version the CLI pins. If the pinned CLI signs with the legacy secret, every check reports that and the
  eval measures nothing until the seed enables signing keys.
- **The second process is the scorer's model of a changed project.** The proxy changes the key set and Auth's answer about
  a token. Any other call from the agent's code goes to the real stack.
- **The hook is an interception.** It redirects TCP connections to the stack's port. A client that reaches Auth some other
  way, such as another address or a unix socket, is not counted.
- **The guide-read check was not exercised.** It needs an agent's tool calls.
