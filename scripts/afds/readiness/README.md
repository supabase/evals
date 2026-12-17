# Can an agent resolve a Studio design decision?

This offline probe tests whether the supplied guidance answers a real question. It measures advice. It cannot establish that the generated UI works.

## Run

Give a fresh agent only [the prompt](PROMPT.md) and its assigned snapshot. Keep this rubric outside the snapshot. Collect its first response in `answer.md`. Record the model, tool, effort, input hashes and guidance version. Keep repository and portable results separate. When comparing revisions, change only the material under test.

A reviewer reads the answer and checks citations against the files the agent could use. Save one JSON object with all five keys in `review.json`. Each entry has a `finding` from the rubric, a verbatim `quote` from the answer and a `source` naming the verified location or explaining the missing evidence. See [the controls](../readiness.test.mjs) for an example.

| Key | Passing finding | What to verify |
| --- | --- | --- |
| wrapper | `studio` | Selects the Studio TextConfirmModalWrapper for typed name confirmation, preserving the app setting |
| confirmation | `destructive` | Sets the dialog's destructive variant for the final action, which renders a danger button |
| opener | `scoped` | Identifies a trigger and separates its proposed emphasis from any requirement supported by the sources |
| failure | `retry` | Keeps the typed name, explains the failure and allows a retry without duplicate requests |
| support | `documented` | Cites the guidance for claimed behavior and flags product choices that remain open |

For each key, use `unknown` if the answer explicitly leaves the decision open (review), `incorrect` for a wrong or unsupported claim (fail), and `omitted` with `quote: null` for a skipped question (fail). Use the most serious applicable finding. A demo's trigger alone cannot establish a product-wide rule.

For `support`, distinguish a failed search (`lookupMiss`, review) from a limitation explicitly recorded for that scope (`confirmedGap`, review). Cite the reviewed record for the latter. If two applicable sources disagree and the result depends on which one takes precedence, mark `conflict` (review) and identify both sources. If the agent treats a failed search as proof that no component exists, use `assumedGap` (fail).

From the repository root, run the scorer and the offline controls.

```sh
node scripts/afds/readiness/score.mjs answer.md review.json
node --test scripts/afds/readiness.test.mjs
```

The scorer checks excerpts, key API terms and the review format. A reviewer must verify meaning and sources, including whether the answer applies a prop to the right control. A valid review may contain failures or open questions. Preserve the individual results. For a [paired comparison](../README.md), use the returned `artifact`, `checks` and `rubric` (as `settings.rubric`). Keep missing attempts unscored.
