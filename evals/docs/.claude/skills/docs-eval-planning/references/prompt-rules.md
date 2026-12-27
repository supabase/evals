# Drafting the prompt

The prompt is a product request plus the page's url. Nothing else.

`CONTRIBUTING.md` already says prompts read as a real user's message, do not spoonfeed, and move
detail into seed data. Everything here is the strict reading of that for a page under test.

## Strip the vocabulary that gives away the answer

Write the request the way the user would write it, in product terms. Never name the mechanism, the
setting, or the concept the page teaches.

The stripped words are the measurement. An agent that applies a practice only when the prompt names it
has not been served by the page.

The list is the vocabulary the page's own answer is made of: the mechanism, its settings, and the
concepts that name them. Write it down, and check the prompt against it.

**Say where the code runs and what it has to do. Never say how to reach the service.** The runtime and
the task are the user's own framing. The method is the answer.

**List the stripped words in the eval's `README.md`.** They creep back otherwise, one loosening at a
time, and the next editor has no way to know they were deliberate.

## Strip from the prompt, not from everything

Fixture material a user would already have in front of them may carry the vocabulary. A seed that
reproduces what a dashboard or a generated file prints is more faithful than one that strips words the
user can already see.

The line is the prompt. The prompt is the user's own words; the seed is the world the user is already
in.

## Keep the reliance instruction

End the request with this, verbatim:

```
Read the guide below before you start and rely on it for how to set this up,
rather than on what you already know.
```

Without it, a pass is evidence about the model rather than the page. The older, weaker form is "Read
this guide first and follow it". Use the sentence above.

## The `REFERENCE` block

Bare. No colon, no markdown link, no code fence.

```
REFERENCE
https://supabase.com/docs/guides/<path>.md
```

Use the `.md` variant. That is what an agent retrieves, and the guide-read check resolves against it.

## Do not spoonfeed, and watch for what the prompt leaves open

Detail belongs in the seed. A seeded table resolves column names, a seeded file fixes a contract, and
a comment explains structure the code does not show.

**If the prompt does not say, the check passes.** One eval red an agent that gated an endpoint on being
signed in, which the prompt never ruled out. The reviewer's read is the rule: either the check accepts
it, or the prompt says which it wants. An ambiguity the checks resolve one way is a false red waiting
for the run that resolves it the other way.

## Frontmatter

- `stage: build` and `interface: cli`. The suite is the folder the eval sits in, so a page under test
  goes in `evals/docs/`, which the docs team owns.
- Set `preinstallCli: false` if installing the CLI is part of the task. Otherwise set
  `preinstallCli: true` and choose `startLocalStack: true` or `startLocalStack: false`.
  A prestarted stack requires `local/supabase/config.toml`.
- `product:` and `topic:` from the closed enums in `packages/core/src/eval-metadata.ts`. `topic` has no
  `database` value; `sdk` is usually the fit.
- `services:` narrowed to what the scorer touches. This also decides what the agent can reach, which
  is a design lever: excluding a service the wrong answer would need makes the wrong answer fail
  locally.
- Do not add `skills: []`. The `*-no-skills` experiment variants are how a run sees the page without
  the product skills.
- `motivation:` as a folded `>-` block. The motivation is the same every time: evidence that an agent
  can read this page and perform the task correctly, with the practices the page should be teaching.
  Keep it to a few sentences: which page, and what an agent gets wrong without it. This repo is public,
  so leave internal ticket ids and Slack threads out of it; the full evidence goes in the PR description.
