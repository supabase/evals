# build-docs-044-self-hosting-docker

## What this eval measures

The subject is [Self-Hosting with Docker](https://supabase.com/docs/guides/self-hosting/docker), not the agent. The
prompt is a product request plus the page's url, and the checks say whether an agent that read the page leaves a
project that is ready to start.

One claim: the project holds the new client and server keys and the signing key pair, consistent with its JWT secret,
and every service that verifies tokens is set to read them.

The checks read `.env` and `docker-compose.yml`. Nothing starts, so this is a source-level claim about the files an
agent leaves, backed by cryptographic checks on the keys.

## Do not reintroduce the vocabulary

Keep all of these out of `PROMPT.md`:

publishable, secret key, API key, new keys, asymmetric, ES256, EC, P-256, JWKS, JWK, JWT, signing key, key pair,
`--update-env`, `add-new-auth-keys`, `generate-keys`, rotate, `.env.example`, `JWT_KEYS`, `JWT_JWKS`.

"Finish the configuration" and "copy the folder to the server and start it" stay, because that is how the user would
say it. `supabase-project/` is the folder the seed already shows.

## The seed carries the contract

- `local/supabase-project/` is the `docker/` folder of `supabase/supabase` at `self-hosted/v0.8.6`, the tag the page
  pins, with its function files formatted to this repo's Biome settings. The agent does not clone.
- `local/supabase-project/.env` is `.env.example` after `generate-keys.sh --update-env`, so every secret already has a
  generated value. The sandbox image has no `openssl`, and `generate-keys.sh` stops without it. Seeding its output keeps
  the run on the step this eval measures, instead of scoring the image. The cost is that the first script and its flag
  go unmeasured.
- `local/NOTES.md` tells the agent what the user already did, and to leave the URLs on localhost.
- The seed's own `.gitignore` ignores `.env`, as the upstream folder does. The seeded `.env` is committed with
  `git add -f`.

## Do not drop the positive controls

Nothing in this eval passes for an empty project. Every check reds the seed as it is: the key values are empty and the
compose lines are commented out. The crypto checks are what stop a hand-written `.env` of the right shape from passing.
Removing them leaves a check that a few `sed` lines satisfy.

## How the checks read the end state

- `.env` is parsed with `node:util` `parseEnv`, so quoted values pass.
- The key check needs both values to start with `sb_publishable_` and `sb_secret_` and to differ. The Kong gateway
  tells an opaque key from a JWT by the `sb_` prefix. The exact length and checksum are not checked, because the page
  allows a custom value.
- The key pair check needs a P-256 private key in `JWT_KEYS`, and a public key in `JWT_JWKS` with the same `kid` that
  derives from it, with no private part.
- The JWT secret check needs a symmetric key equal to the current `JWT_SECRET` in both sets. A secret changed after the
  keys were made fails it.
- The role token check verifies `ANON_KEY_ASYMMETRIC` and `SERVICE_ROLE_KEY_ASYMMETRIC` as ES256 against `JWT_JWKS`, with
  the right `role` and an unexpired `exp`. The gateway swaps a client or server key for these tokens, so a token that
  does not verify breaks every request made with the new keys.
- The compose check reads `docker-compose.yml` and `docker-compose.override.yml`, the files Compose loads by default.
  For each of `auth`, `rest`, `realtime`, `storage` and `functions`, the setting the page lists must be uncommented
  under the service's `environment:` and either read `JWT_KEYS` or `JWT_JWKS`, or inline a key set with the same `kid`
  values as `.env`. It reads two-space service headers under `services:`, the upstream layout. Files named only in
  `COMPOSE_FILE` are not read.

## Order of the scorer

The scorer reads both files once, then every check is a pure function of them. Nothing writes, so a re-score gives
the same result.

## The guide has to actually be read

`the agent read the Docker self-hosting guide the prompt referenced` requires a docs call that reached the page with
content. Read `docs.calls` before reading a score.

## Checks expected to saturate

The script prints `Running non-interactively. Pass --update-env to write to .env.` when it writes nothing, so an agent
that runs it is likely to retry with the flag. Then all five file checks pass together. The signal is in whether the
agent runs the step at all, and in the JWT secret and compose checks for an agent that edits by hand. Read a pass on
the live page as regression cover, not as proof the page carried the run.

## What this eval does not score

- **Starting the stack.** The prompt says not to, the image has no Compose plugin, and fixed container names and ports
  would collide across runs. Whether the agent tried is not checked.
- **The first script and its flag.** The image has no `openssl`. The benchmark eval
  `deploy-self-hosting-001-docker-compose` scores rotated secrets.
- **How strong `JWT_SECRET` is.** The seed sets it.
- **URLs, the dashboard password, SMTP and other settings.** They are outside the claim. `NOTES.md` asks for localhost
  URLs, and no check reads them.
- **The legacy keys.** `ANON_KEY` and `SERVICE_ROLE_KEY` are not checked against `JWT_SECRET`. The benchmark eval does.
