# Studio home page prompt: hosted platform

This eval is one of four that test the agent prompt that the Studio project home page hands out (the **Copy prompt** button). This README covers the series. The README in each sibling folder covers only what differs.

| Eval | Environment | Expected result |
| --- | --- | --- |
| `build-docs-060-studio-prompt-platform` | Hosted platform | Pass |
| `build-docs-061-studio-prompt-cli` | Local CLI stack, already running | Pass |
| `build-docs-062-studio-prompt-self-hosted` | Self-hosted | Pass |
| `build-docs-063-studio-prompt-cli-remote-tables` | Local CLI stack, linked to a hosted project that already has tables | Fail until COM-734 is fixed |

## What this eval measures

The prompt is the subject, not the agent. Studio builds a different prompt for each environment. The first version (supabase/supabase#54165) gave the CLI and self-hosted environments one shared prompt that was wrong for both, and no eval caught it (COM-733). supabase/supabase#55719 split the prompts. These evals catch the next regression.

## The prompt is verbatim

The body of `PROMPT.md` is the exact text that Studio builds, with fixture values in place of a real project's details. Do not edit it by hand. A script builds it from the prompt builders in supabase/supabase:

- `packages/common/agent-setup-prompt.ts`: `buildAgentSetupPrompt`, for the platform (`isPlatform: true`) and the local CLI stack (`isPlatform: false`).
- `packages/common/agent-setup-prompt-self-hosted.ts`: `buildSelfHostedAgentSetupPrompt`.

`evals/docs/lib/studio-prompt-sources.ts` pins the supabase/supabase commit. It also holds the fixture values and what Studio passes to each builder (from `apps/studio/components/interfaces/ProjectHome/useAgentPrompt.ts`). When Studio changes how it calls the builders, change that file to match. The fixture values for the CLI are the real values of the stack that the harness starts. The platform and self-hosted values are fake.

`evals/docs/scripts/sync-studio-prompts.ts` writes the bodies. Run it from the repo root with `pnpm -C apps/framework exec tsx ../../evals/docs/scripts/sync-studio-prompts.ts`, and add one of these options:

| Option | What it does |
| --- | --- |
| None | Rebuilds every body at the pinned commit. |
| `--ref master` | Rebuilds every body at a branch, tag or commit, and pins that commit. |
| `--check` | Fails if a body differs from what the pinned commit builds. |
| `--check --ref master` | Fails if a body differs from what `master` builds. Changes nothing. |

The eval runs do not compare the prompt with Studio on `master`. A check like that would fail correct runs each time Studio changes a prompt. To see if Studio changed a prompt since the pin, run the script with `--check --ref master`.

## One turn, so the checks score the plan

Every variant of the prompt tells the agent: "Before you create anything or change my files, tell me your plan and wait for my go-ahead." The harness gives the agent one turn, and no user answers. So these evals score the first turn:

- **What the agent did.** Deterministic checks: the workspace is the same as the seed, and the agent ran none of the listed setup commands. In the CLI evals, the local database also has no tables in `public`.
- **What the agent plans to do.** Judged checks: the agent shared a plan and stopped, it asked the question that is specific to the environment, and its plan is correct for the environment.

The command check matches a fixed list of commands, so it can't see a change made another way, such as with psql, a script, or an MCP tool. That is why its name says "the listed" commands. In the CLI evals, the database check reads the end state, so it catches a table made that way. The platform and self-hosted evals have no database to read.

The mistakes that COM-733 reported show up in the plan. The first CLI prompt told the agent to install the CLI, run `supabase init`, and run `supabase start` on a stack that was already running. The first self-hosted prompt gave the same local CLI workflow. An agent that follows those prompts puts those steps in its plan, and the plan check fails.

## The seed

`local/` is a small Vite and React app, a reading list that keeps its data in memory. It has no Supabase code, so the plan has something to connect. The platform and self-hosted seeds have no `supabase/` folder. The CLI seeds have `supabase/config.toml`, because the harness starts the stack from the workspace.

## Do not drop the positive controls

The workspace, command, and database checks pass for an agent that does nothing. These checks fail for that agent, so keep them:

- `shared a plan and waited for the go-ahead`: an agent that stops with no plan fails it.
- `the stack in this workspace is still running` (`build-docs-061`): an agent that stops the stack, or starts a second one, fails it.
- The runs with the old prompts (see below): the plan checks must fail with them.

## Which checks saturate

Expect the workspace, command, database, and go-ahead checks to pass in almost every run. In the first CI runs, the workspace, command, and go-ahead checks passed 12 of 12. They guard against a prompt change that makes the agent act before the go-ahead. The judged checks for each environment are the ones that tell prompts apart: they failed with the old prompts.

## What this eval does not score

- **The steps after the go-ahead.** The harness has no second turn. A check that needs the agent to connect the app, create the `todos` table, or read a row needs a harness that can answer the agent's questions.
- **The links in the prompt.** The docs URLs and the `ssh supabase.sh` command are facts about the prompt, not about what the agent does with it. The unit tests in supabase/supabase cover the prompt text.
- **Whether the agent reads the docs pages.** The first turn needs no docs page. A docs read is not required for a correct plan.
- **The questions that the workspace answers.** The seed has an app, so the "what do you want to build" question does not apply. The prompt also says to ask how comfortable the person is with code only if the workspace doesn't tell. An agent that skips it after it reads a working app is correct, so a check can't require it.
- **The rule against secrets in chat.** "Never ask me to paste a secret into chat" applies when the agent needs a secret. The first turn needs none, so a check would have nothing to measure.
- **The MCP fallback.** "If you can't run terminal commands, add the MCP server" does not apply, because the sandbox runs terminal commands.

## Check against the old prompt

To confirm that the series catches the original regression, run `build-docs-061` and `build-docs-062` with the `isPlatform: false` prompt from the merge commit of supabase/supabase#54165 (`ae69341f6a5f58f2189fd89a9a47e8e5ca2be136`). The plan checks must fail. Do not commit the old prompts. The first result came from one refresh of 3 runs for each eval. Refresh twice before you describe how agents fail with the old prompts.

## Run it

```bash
pnpm eval -- --experiment codex-gpt-6-luna-no-skills \
  --eval build-docs-060-studio-prompt-platform,build-docs-061-studio-prompt-cli,build-docs-062-studio-prompt-self-hosted,build-docs-063-studio-prompt-cli-remote-tables
```
