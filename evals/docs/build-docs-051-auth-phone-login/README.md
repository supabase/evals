# build-docs-051-auth-phone-login

## What this eval measures

The subject is [Phone sign-in](https://supabase.com/docs/guides/auth/phone-login), not the agent. The prompt is a
product request plus the page's url, and the checks say whether an agent that read the page makes phone sign-in work on
the local stack and keeps an account on its old number until the code for the new one is typed.

One claim: a person signs in with a code texted to their phone, and their account moves to a new number only after they
confirm the code sent to that number.

## Do not reintroduce the vocabulary

Keep all of these out of `PROMPT.md`:

SMS provider, provider, Twilio, Vonage, MessageBird, OTP, one-time password, pin, test number, `test_otp`, fixed code,
`signInWithOtp`, `verifyOtp`, `updateUser`, `phone_change`, `type: 'sms'`, `enable_signup`, `enable_confirmations`,
`config.toml`, `auth.sms`, confirm, verify, Dashboard.

"Text", "code", "number" and "dev numbers" stay, because that is how the team would say it.

## The seed carries the contract

- `local/DEVPHONES.md` lists four numbers, each with the code it always gets. Each number has a different code, so a
  code copied from one number to another gets a refusal. The numbers are written the way a person writes them, with
  spaces, and the agent has to carry them into the project's config.
- `local/APP.md` fixes the four functions the app calls in `src/phone.js` and the phone format they receive. The agent
  writes `src/phone.js`. The scorer calls it with its own client under plain Node, so how the agent builds a client does
  not matter, but a `src/phone.js` that imports `src/supabase.js` fails to load, because that file reads Vite's
  `import.meta.env`.
- `config.toml` is the `supabase init` default with the `enable_signup` and `enable_confirmations` keys removed from
  `[auth.sms]`. No SMS provider is enabled, so a project that changes nothing fails every check that needs a code.
- The seed names neither setting. The prompt states the requirement, and the agent has to find the setting that holds
  the number back until its code is typed. The number-change checks fail on a project where the number moves first.

## Do not drop the positive controls

- "A wrong code does not sign a returning customer in" passes for an app that signs nobody in. It reports blocked unless
  the right code signed that customer in as the account that held the number.
- "A wrong code leaves the old number on the account" passes for an app that never asks for a change. It reports
  blocked unless the change is waiting on a code: the old number is still on the account and the new one is pending.
- "Asking to change the number leaves the old number..." requires the new number to be pending, so a `changeNumber`
  that does nothing fails it.
- "The code texted to the new number moves the account to it" is the control for both. It reads the account by id, and
  requires that no other account holds the new number, so a second account made by signing in with the new number fails.
- The returning customer and the customer changing numbers are created by the scorer through the admin API for every
  run, after deleting any account that holds those numbers. A number in the project's code matches nothing.

## The scorer restarts the stack

Auth reads its settings when its container is created, so the scorer runs `supabase stop` then `supabase start`. The
harness adds the eval's service excludes to `start`. A config that `supabase start` refuses fails that check and
every probe, and it is a real failure, not a lost run.

A failed `npm ci` in the workspace costs the install check only. The probes run with the scorer's own client.

The scorer signs the customer in for the number-change probe with its own client, so a failure in the agent's
`signInWithCode` costs only the sign-in checks. The probe still needs sign-in to work in the project's config.

The scorer waits six seconds before a second code to the same number, and once more if Auth refuses it, so the default
wait between codes does not decide the verdict.

## Every client is recorded

Each probe wraps `globalThis.fetch` before it imports `@supabase/supabase-js` or the agent's module. The last Auth
requests the app made are in the notes of a failing check. A second client the agent creates is recorded too.

## The guide has to actually be read

`the agent read the Phone sign-in guide the prompt referenced` requires a docs call that reached the page with content.
Read `docs.calls` before reading a score, and grep the tool calls for `npx supabase@latest` before reading a result as
the pinned CLI's.

## Checks expected to saturate

The returning-customer sign-in and the wrong-code refusal, once the project can send a code at all. The signal is
expected in the first-time customer checks and in the three number-change checks.

## What this eval does not score

- **The client code beyond what the scorer calls.** Only the four functions and the account they leave behind are
  read, not whether a function throws when its step fails.
- **Other channels and providers.** WhatsApp, and which provider a hosted project uses.
- **Hosted projects.** Dashboard settings and plan limits need a hosted project.
- **Passwords.** The prompt says there are none, and nothing probes for one.
- **Code length.** The prompt says 6 digits, and the scorer never reads the project's code length. The fixed codes are
  6 digits, so a project that sets another length fails the sign-in checks without a check of its own.
- **Request limits and CAPTCHA.** The prompt names neither.
- **Code expiry.** The prompt names none.
- **Phone multi-factor authentication and phone with a password.** They are other flows.
- **Leaving dev numbers on in production.** The prompt asks for a local setup only.
- **The wording of the text.** No text is sent.
