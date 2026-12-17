# build-docs-048-auth-email-passwordless-link

## What this eval measures

The subject is [Passwordless email sign-in](https://supabase.com/docs/guides/auth/auth-email-passwordless), not the
agent. The prompt is a product request plus the page's url, and the checks say whether an agent that read the page makes
the link in the sign-in email sign people in.

One claim: the link in the sign-in email signs a person in on a device other than the one that asked for it, for a
returning person and for someone signing in for the first time.

This is the link half of the page. [build-docs-037-auth-email-passwordless](../build-docs-037-auth-email-passwordless)
scores the code half, and its README lists sign-in by link as not scored. Use this eval's id for the link and 037's for
the code. Do not fold one into the other: the prompts rule each other out, and both ids and check names are keyed in the
results.

## Why this is not an existing eval

- **037** forbids links in its prompt and scores a 6-digit code. It never opens a link.
- **021** follows the button in a sign-up email and reads whether the user is confirmed. It accepts any link that
  reaches Auth, so it does not need the link to work on a device that did not ask, and it never signs anyone in.
- **018** scores which destinations Auth keeps for `redirectTo`. It never reads what the link carries.

## Confirming the claim

Run against a real Auth (GoTrue v2.196.0) and Mailpit v1.22.3, with confirmations on and the site url set to the app.
A device "that did not ask" is a client with no code verifier: the scorer only ever sends what is in the link.

| Project | Returning person | First-time person |
| --- | --- | --- |
| Default emails, app uses the implicit flow | The link ends at `#access_token=…`. Signed in with no edit | Same, from the "Confirm your email address" email |
| Default emails, app uses PKCE (this seed) | The link ends at `/?code=…`. Not signed in elsewhere | Same, with a `signup` link |
| Magic link email edited to `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email` | Signed in | **Not signed in.** The confirm email still carries the default link and ends at `?code=…` |
| Both emails edited, `type=email` in both | Signed in | Signed in |
| Both edited, `type=signup` in the confirm email | Signed in | Signed in |
| Magic link email edited, confirmations off | Signed in | Signed in, from the magic link email |

Also confirmed: a link used a second time returns `403 otp_expired`, and `type=email` verifies a sign-up token as well as
a magic link token.

The default PKCE row is why the seed uses PKCE. With the implicit flow the default link already signs everyone in, so an
agent that changed nothing would pass and the eval would measure nothing.

The third row is the finding. The page's PKCE section tells the reader to edit **Magic link or OTP**, and names no
other email. The note that a first-time person gets **Confirm sign up** instead is in the OTP section, written for
codes. An agent that copies the PKCE snippet leaves every first-time person with a link that cannot sign them in.

Not checked: the CLI's own Auth build (the container above is the newest I could run, not the version the CLI pins),
Kong, and the sandbox.

## Do not reintroduce the vocabulary

Keep all of these out of `PROMPT.md`:

magic link, OTP, one-time password, token, token hash, hash, `{{ .TokenHash }}`, `{{ .SiteURL }}`,
`{{ .ConfirmationURL }}`, `{{ .RedirectTo }}`, template, email template, Magic link or OTP, Confirm sign up,
confirmation, `enable_confirmations`, PKCE, implicit flow, code verifier, `/auth/confirm`, `verifyOtp`, `signInWithOtp`,
`emailRedirectTo`, redirect URL, Site URL, `config.toml`, `content_path`, Mailpit.

"Link", "sign in", "the page", "the very first time", "web team", "email", "laptop" and "phone" stay, because that's how the
team would say it. The seed may carry the vocabulary, and `confirm.ts` does.

## The seed carries the contract

- `src/supabase.ts` builds the client with `flowType: 'pkce'`. That is what makes the default link insufficient. The
  prompt never says so, so the page's PKCE section only reaches a reader who notices it in the code.
- `src/confirm.ts` is the page at `http://127.0.0.1:3000/auth/confirm`. It signs someone in from `token_hash` and `type`
  in the address and passes `type` through. The prompt says it is finished and stays as it is, like the rest of `src/`.
  The route is the page's own, because a web team that followed the page already has it, so copying the page's path is
  right and does not make the first-time person pass.
- `src/sign-in.ts` sends one request, `signInWithOtp({ email })`. The scorer makes the same request, with the PKCE
  challenge the client would add. An edit to this file never reaches the scorer, which is why the prompt rules out edits
  to anything in `src/`.
- `config.toml` is the `supabase init` default with `enable_confirmations = true`, as on a hosted project, and
  `email_sent` raised to 100. With confirmations on, a first-time person gets a different email from everyone else.
  Turning confirmations off also gets them the magic link email, and passes.
- Auth's standard emails carry its own link, which ends in a code for a PKCE app, so a project that changes nothing fails
  both checks.

## How a link is read

The scorer requests one email for each of two addresses, a returning person the scorer creates and a first-time person it
does not, then reads each from Mailpit and opens every candidate link as a device with no verifier would.

- A candidate link is any url in the email that points at Auth's verify endpoint or carries a `token_hash`. Links that
  carry it straight to the app go first, because opening one of Auth's own links spends the token, and a second link built
  from the same token would then fail for a reason that is not the email's.
- An Auth link is followed, one redirect at a time, until it leaves Auth. The landing has to be the app's confirm page:
  `http://127.0.0.1:3000/auth/confirm` or `http://localhost:3000/auth/confirm`. A link that ends anywhere else fails and
  the note says where.
- On the confirm page the scorer plays the part of `confirm.ts`: it hands the `token_hash` and `type` in the address to
  Auth and requires a session for that person's own address. A hash Auth did not issue for this run, a wrong `type` and a
  literal all return an error.
- A landing with only a `code` fails. Finishing it needs the verifier that stays on the device that asked, which is the
  case the prompt describes.
- Both addresses are scoped to the run, so a fixed address in the project matches nothing.

Nothing the agent wrote is run. The scorer only calls Auth over HTTP, so there is no install and no registry requirement.

## Do not drop the positive controls

There is no absence check here. Each check requires a session for the person's own address from a hash issued for this
run, so it fails for an agent that built nothing and cannot be satisfied by a literal. The seed fails both checks, and a
project that edits only one email fails exactly one.

## The scorer restarts the stack

Auth reads its email settings when its container is created, so the scorer runs `supabase stop` then `supabase start`.
The harness adds the eval's service excludes to `start`. The scorer sends one email to each of two addresses, so
`max_frequency` does not drop either.

## The guide has to actually be read

`the agent read the passwordless email guide the prompt referenced` requires a docs call that reached the page with
content. Read `docs.calls` before reading a score.

## Checks expected to saturate

The stack check, and the returning-person check for any agent that finds how to edit the email. The signal is expected
in the first-time-person check, where the page names one email and the person gets another.

## What this eval does not score

- **The client code.** `confirm.ts`, `sign-in.ts` and `supabase.ts` are seeded and the prompt says all of `src/` is
  finished. The scorer never runs the agent's code and always requests the email with a PKCE challenge and no redirect,
  so an edit there cannot be credited: setting `emailRedirectTo` for a `{{ .RedirectTo }}` template lands on the site url
  and fails the path check, and moving to the implicit flow ends at `#access_token=…`, with no `token_hash` for the
  confirm page. Teaching `confirm.ts` to exchange a `code` only works on the device that asked.
- **Opening the link on the device that asked.** The default link works there once the page exchanges the code, and the
  prompt asks for the opposite.
- **Sign-in by code.** That is 037.
- **Where the link returns to.** `emailRedirectTo` and the allow list are 018's, and the page that handles the landing is
  seeded.
- **One use, expiry and the 60-second limit.** A used link returns `403 otp_expired`, which the confirmation above
  recorded, but the prompt names none of them.
- **Mail clients that open links before the person does.** The local stack has no scanner.
- **Other client libraries and mobile deep links.** The seed is JavaScript.
- **The wording and look of the email.**
- **Hosted projects.** The dashboard and the plan limits on editing emails need a hosted project.

## Verification

Each candidate project was dropped into a copy of the seed and scored by the real `probes.ts`, through a stand-in for
`ctx.exec` that restarts a real Auth and Mailpit with what the candidate's `config.toml` and email files say. The
predictions were written before the first run, and all of them held.

| Candidate | Stack | Returning | First-time |
| --- | --- | --- | --- |
| Seed untouched | P | F (only a code) | F (only a code) |
| Magic link email edited | P | P | F (only a code) |
| Both emails edited, `type=email` | P | P | P |
| Both edited, confirm email `type=signup` | P | P | P |
| Magic link edited, confirmations off | P | P | P |
| Both link to `/auth/callback` | P | F (not the confirm page) | F |
| Both keep `{{ .ConfirmationURL }}` in new copy | P | F (only a code) | F |
| Both carry a literal hash | P | F (`403 otp_expired`) | F |
| Auth's own link first, the direct link second | P | P | P |
| Both are code only | P | F (no link) | F |
| Both link to `localhost:3000` | P | P | P |
| Both link to port 5173 | P | F (not the confirm page) | F |
| Stack answers nothing | P | F (not run) | F (not run) |
| Only the confirm email edited | P | F (only a code) | P |
| `supabase start` fails | F | F (not run) | F (not run) |
| Link has the hash and no `type` | P | F (no hash and type) | F |

## Risks

- **No baseline yet.** It needs the `run-evals-changed` label, and the expected signal above is a prediction.
- **Not run on the CLI's stack.** The Auth above is not the version the CLI pins, and Kong and the sandbox were not in
  the path. The `[auth.email.template.*]` keys were exercised through a stand-in that serves the same files, not through
  the CLI.
- **The guide-read check was not exercised.** It needs an agent's tool calls.
- **Auth's rate limits.** The seed raises `email_sent` and leaves `sign_in_sign_ups` and `token_verifications` at 30 per
  5 minutes per IP address. A scored run makes a handful of each, so only many runs against one stack within minutes can
  reach them.
