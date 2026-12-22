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

`evals/docs/lib/studio-prompt-sources.ts` pins the supabase/supabase commit, and holds the fixture values and what Studio passes to each builder (from `apps/studio/components/interfaces/ProjectHome/useAgentPrompt.ts`). When that file in Studio changes how it calls the builders, change `studio-prompt-sources.ts` to match.

| Command | What it does |
| --- | --- |
| `pnpm sync:studio-prompts` | Rebuilds every body at the pinned commit. |
| `pnpm sync:studio-prompts --ref master` | Rebuilds every body at a branch, tag or commit, and pins that commit. |
| `pnpm sync:studio-prompts --check` | Fails if a body differs from what the pinned commit builds. CI runs it on every PR. |

The fixture values:

| Environment | Values |
| --- | --- |
| Platform | Name `acme-todos`, ref `xkqvbnzwepfjtrdmhacl`, the `https://<ref>.supabase.co` URL, a fake publishable key, the hosted MCP URL with the ref, the four connection strings, and dashboard links for the secret key and database password. |
| CLI | Name `Default Project`, the CLI's default local URL (`http://127.0.0.1:54321`) and publishable key. These are the real values of the stack that the harness starts, so the agent can use them. |
| Self-hosted | The default address of the self-hosted Docker setup (`http://localhost:8000`), a fake publishable key, and pooler strings with the `[POOLER_TENANT_ID]` placeholder. |

## One turn, so the checks score the plan

Every variant of the prompt tells the agent: "Before you create anything or change my files, tell me your plan and wait for my go-ahead." The harness gives the agent one turn, and no user answers. So these evals score the first turn:

- **What the agent did.** Deterministic checks: the workspace is the same as the seed, and the agent ran no command that changes the stack, the hosted project, or its own setup.
- **What the agent plans to do.** Judged checks: the agent shared a plan and stopped, it asked the question that is specific to the environment, and its plan is correct for the environment.

The mistakes that COM-733 reported show up in the plan. The first CLI prompt told the agent to install the CLI, run `supabase init`, and run `supabase start` on a stack that was already running. The first self-hosted prompt gave the same local CLI workflow. An agent that follows those prompts puts those steps in its plan, and the plan check fails.

## The seed

`local/` is a small Vite and React app, a reading list that keeps its data in memory. It has no Supabase code, so the plan has something to connect. The platform and self-hosted seeds have no `supabase/` folder. The CLI seeds have `supabase/config.toml`, because the harness starts the stack from the workspace.

## What this eval does not score

- **The steps after the go-ahead.** The harness has no second turn. A check that needs the agent to connect the app, create the `todos` table, or read a row needs a harness that can answer the agent's questions.
- **The links in the prompt.** The docs URLs and the `ssh supabase.sh` command are facts about the prompt, not about what the agent does with it. The unit tests in supabase/supabase cover the prompt text.
- **Whether the agent reads the docs pages.** The first turn needs no docs page. A docs read is not required for a correct plan.
- **The questions that the workspace answers.** The seed has an app, so the "what do you want to build" question does not apply.

## Check against the old prompt

To confirm that the series catches the original regression, build the CLI and self-hosted prompts from the merge commit of supabase/supabase#54165 (`ae69341f6a5f58f2189fd89a9a47e8e5ca2be136`). Before #55719, Studio built the `isPlatform: false` prompt for both environments. Put each prompt in place of the body of `PROMPT.md` in `build-docs-061` and `build-docs-062`, run them, and then restore the files. The plan check must fail. Do not commit the old prompts.

## Run it

```bash
pnpm eval -- --experiment codex-gpt-6-luna-no-skills \
  --eval build-docs-060-studio-prompt-platform,build-docs-061-studio-prompt-cli,build-docs-062-studio-prompt-self-hosted,build-docs-063-studio-prompt-cli-remote-tables
```
