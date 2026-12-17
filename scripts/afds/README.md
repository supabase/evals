# Compare design guidance

These commands stage a blind attempt and compare reviewed first attempts. They do not start an agent. The prompts, reviewers, task-specific checks and reserved solutions live outside the shared repository.

## Prepare a trial

Provide an isolated starter tree at a pinned revision. Exclude Git history, other solutions, prior outputs, environment files, credentials and installed dependencies. Keep existing product instructions. Place the neutral task text outside that tree. A fresh worker receives only the contents of `message.txt` and its own `workspace/` as its current directory. Never expose the containing directory, receipt, scenario name, test files or other workers. Use a disposable file sandbox with no access to the evaluator or production services.

Run from the repository root with Node 24. Use one fresh destination for each first attempt.

```sh
node scripts/afds/conditions.mjs "$SEED" "$BRIEF" "$CONDITION" "$OUT" "$RELEASE" "$SKILL" "$CLIENT"
```

Set `CLIENT` to `codex` or `claude-code` and keep the target skill name fixed across the group. The approved release contains only runtime guidance. The guide and component index must be valid independently to measure their individual effects. Keep their version and hashes fixed wherever they appear.

| Condition | Files added to the existing snapshot | User request |
| --- | --- | --- |
| baseline | None | Original |
| guide | `design.md` | Original |
| metadata | `components.json` | Original |
| both | Both files | Original |
| auto | Both files and one skill in the client's discovery directory | Original |
| explicit | Identical workspace to auto | Same request plus a sentence asking for the skill |

The program reads the release entry from `.agents/skills/<name>/SKILL.md`. Optional `runtime.json` at the release root maps each skill name to the reviewed relative paths it needs, for example `{"example":["references/decisions.md"]}`. Only that entry and listed files under references, assets or scripts are included. Keep tests and answers out of the list. If the starter already contains a candidate input, resolve the conflict before using it as a control. Existing unrelated skills stay unchanged.

Put any shared project lookup instructions in the starter before staging the pair. The stage command leaves project instructions unchanged. It checks the copied files against their inputs. It normalizes the literal snapshot placeholder to the current directory. It records SHA-256 digests in `receipt.json`. Copy the workspace into the actual client isolation boundary. Check the contents again before the attempt. User-level skills, custom system prompts and tools can contaminate a comparison. Disable them or keep them identical and document them in the environment. If the tool cannot expose skill access, leave loading unknown.

## Record the first attempt

Use one evaluator record per planned attempt. The test file includes complete example objects. The record includes the original receipt with these fields alongside it.

| Field | Required information |
| --- | --- |
| settings | Identical task, run ID for the comparison, model, tool and version, effort, environment and rubric hash for the group. Optional `releaseVersion` identifies the design release, for example `0.1.0` |
| attempt | The number 1 |
| status | finished, failed or missing |
| artifact | SHA-256 of the frozen output. Use null if no result is available |
| trace | Whether the trace is complete, the evidence source or null and the events |
| checks | One entry per rule with state and evidence. Use pass, fail, review or exempt. Explain each exception and its approval |
| reference | similar, different or unreviewed. Review the reference after scoring the task |

Only the evaluator can confirm a successful read or invocation. Record the canonical workspace path, the event kind, success, a pointer to evidence, and timing relative to the decision. Use `before`, `after` or `unknown`. Resolve client path aliases when necessary. A search result or a model's own report does not prove that the file was read. A missing event in a partial trace cannot establish that the agent skipped the skill.

For missing or failed runs, supply an empty checks object, a null artifact and an unreviewed reference. Preserve the reason in the run log. Never replace a failed first attempt with a successful retry.

## Compare

```sh
node scripts/afds/compare.mjs reviewed-attempts.json
node --test scripts/afds/conditions.test.mjs
```

Supply a JSON array from one matched group. Freeze the same rubric before scoring. The output preserves evidence and shows each rule's state for the available pairs. It records the activation contrast separately. A difference between automatic and explicit requests could come from the wording itself. Inspect evidence of actual loading before diagnosing the cause. The comparison never uses similarity to the merged implementation to decide a pass.

### Compare a revised registry entry

Keep the brief, starter, lookup instructions, guide, reviewer criteria, tool and model fixed. Stage the `both` condition twice, once from each release directory. Put the original record first in the JSON array.

```sh
node scripts/afds/compare.mjs --metadata-revision reviewed-pair.json
```

This mode accepts exactly two records with distinct `components.json` hashes. It reports both hashes and the change in each check. Use the same design release version for two drafts of that release. Confirm by diff that the registry changed only as planned. The command checks file identities. A reviewer checks the meaning of the changes. The default comparison rejects duplicate conditions.

When a task fails, reproduce the observation. Decide whether to fix a shared control, improve a source or example, adjust how guidance is found, or ask for a product decision. Put a proposed rule, rationale, exception, source and repeatable check in front of a reviewer. Keep unapproved suggestions out of the release.
