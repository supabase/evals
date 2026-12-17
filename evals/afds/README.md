# AFDS evaluation cases

For paired product tasks, use the [comparison instructions](../../scripts/afds/README.md). The task snapshots and independent scoring material stay with the evaluator. The two native cases below exercise the test machinery. Their scores alone cannot establish that a design skill helped.

For a written decision, run the [Studio readiness probe](../../scripts/afds/readiness/README.md) separately. It checks a reviewed answer without starting an agent or browser.

## Validate the evaluator

Use these two offline tasks to check the evaluation method. The CSV picker exercises state and keyboard interaction. The service report exercises data accuracy and readability at narrow widths. Both start with one HTML file. Neither case measures production component or token reuse.

## Run the checks

Use the repository's Node and pnpm versions and install its locked dependencies. List the plan without starting a model or loading an environment file.

```sh
cd apps/framework
node --import tsx/esm harness/run-eval.ts --dry --suite afds
```

To test paired comparisons and the two scorers without generating a submission, run `pnpm --filter @supabase-evals/framework test:afds` from the repository root. To request a CI result, use **Refresh eval results** on the branch with `suite` set to `afds`. The pull request label selects other suites by default.

The proposed experiment uses the existing Claude Code Opus 5.5 preset, including its default skills. Both cases use the framework's filesystem sandbox. The host runs Docker. The agent has no Docker socket or MCP servers. The sandbox skips Supabase CLI installation and stack startup. Only the files in each case's `local/` directory are starter files. The framework copies the tests for scoring after the agent finishes. The custom metadata describes the target surface and workflow.

The native scorer runs Vitest against the markup. Its result covers only the named checks. It does not execute the submission's JavaScript or include the separate browser result. A missing test report is a test infrastructure error. Keep a missing browser check open for review.

## Verify the controls

The optional verifier needs Playwright and its matching Chromium. To keep these out of the framework's dependencies, install them in a temporary directory or point `NODE_PATH` at an existing installation. From `apps/framework` run the following in a POSIX shell.

```sh
tools="$(mktemp -d)"
npm install --prefix "$tools" --no-save playwright@1.65.1
"$tools/node_modules/.bin/playwright" install chromium
export NODE_PATH="$tools/node_modules"
node --import tsx/esm ../../scripts/afds/verify.mjs
```

The verifier sends the same HTML to the native scorer and offline Chromium. It tests a good example and deliberately broken variants for each task. It exits with an error if a control produces an unexpected result. The JSON includes the HTML hash, each code result and the issues at each tested width.

For a separate, reviewed file, append `--reviewed csv-picker /absolute/path/index.html` or `--reviewed service-health /absolute/path/index.html`. The process returns a failure if either layer finds a problem. The picker executes inline scripts. Use a disposable isolated runtime for submissions. The verifier's offline setting alone is not a security boundary.

## Review a result

- Check the agent report and transcript for provider errors before interpreting the score. If authentication fails, record a failed run and exclude the starter file from the comparison.
- Match the HTML hash to the submission. Record the prompt, starter, model, effort, skills, guidance revision and test revision with the result.
- Verify that each file shown to the agent belongs in that condition. Change only the intended variable between paired runs.
- Keep browser failures, missing evidence and product decisions separate. Accept alternative designs that satisfy the task. Recheck ambiguous results with a person before changing the guidance.
- Review keyboard order, contrast, screen reader behavior and language in context. For Studio, repeat the task with the real design system and check the rendered components and computed tokens.
