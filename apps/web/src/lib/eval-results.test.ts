import { describe, expect, it } from "vitest"

import { makeResult } from "@/lib/eval-results.fixture"
import {
  EXPERIMENT_SUITES,
  getSuiteResults,
  JOURNEY_STAGES,
  UNASSIGNED_PRODUCT,
  getEvalIds,
  getExperimentRationale,
  getExperimentUploadDates,
  getLastRunDate,
  getModelSummaries,
  getProductKeys,
  getProductResults,
  getVisibleExperiments,
  runTokens,
  scoreResults,
  summarizeExperiment,
  sortResults,
  sortedResults,
} from "@/lib/eval-results"

it("reads the rationale carried by the published result", () => {
  const rationale = { summary: ["Published choice."] }
  const result = makeResult({
    experiment: "pinned",
    experimentRationale: rationale,
  })
  expect(getExperimentRationale("pinned", [result])).toEqual(rationale)
  expect(getExperimentRationale("other", [result])).toBeUndefined()
})

describe("experiment upload dates", () => {
  const results = [
    makeResult({
      experiment: "older",
      experimentCreatedAt: "2026-11-03T00:00:00.000Z",
    }),
    makeResult({
      experiment: "newer",
      experimentCreatedAt: "2026-11-18T00:00:00.000Z",
    }),
    makeResult({ experiment: "undated" }),
  ]

  it("lists dated experiments newest first and skips undated ones", () => {
    expect(getExperimentUploadDates(results)).toEqual([
      { experiment: "newer", createdAt: "2026-11-18T00:00:00.000Z" },
      { experiment: "older", createdAt: "2026-11-03T00:00:00.000Z" },
    ])
  })

  it("reports the newest upload as the last run", () => {
    expect(getLastRunDate(results)).toBe("2026-11-18T00:00:00.000Z")
    expect(
      getLastRunDate([makeResult({ experiment: "undated" })])
    ).toBeUndefined()
  })
})

describe("sortResults", () => {
  const order = (results: ReturnType<typeof makeResult>[]) =>
    [...results].sort(sortResults).map((result) => result.eval)

  it("orders by journey stage before anything else", () => {
    expect(
      order([
        makeResult({ eval: "a", category: "resolve" }),
        makeResult({ eval: "b", category: "build" }),
        makeResult({ eval: "c", category: "investigate" }),
        makeResult({ eval: "d", category: "deploy" }),
      ])
    ).toEqual(["b", "d", "c", "a"])
  })

  it("sorts an unrecognized stage last", () => {
    expect(
      order([
        makeResult({ eval: "unknown", category: "unknown" }),
        makeResult({ eval: "resolve", category: "resolve" }),
        makeResult({ eval: "build", category: "build" }),
      ])
    ).toEqual(["build", "resolve", "unknown"])
  })

  it("falls back to topic, then eval id, within a stage", () => {
    expect(
      order([
        makeResult({ eval: "b", category: "build", primaryCategory: "rls" }),
        makeResult({ eval: "a", category: "build", primaryCategory: "rls" }),
        makeResult({ eval: "c", category: "build", primaryCategory: "cron" }),
      ])
    ).toEqual(["c", "a", "b"])
  })
})

describe("getProductKeys", () => {
  it("collects every product across runs, alphabetically", () => {
    expect(
      getProductKeys([
        makeResult({ product: ["storage"] }),
        makeResult({ product: ["auth", "database"] }),
      ])
    ).toEqual(["auth", "database", "storage"])
  })

  it("dedupes a product that several runs share", () => {
    expect(
      getProductKeys([
        makeResult({ product: ["auth"] }),
        makeResult({ product: ["auth", "database"] }),
      ])
    ).toEqual(["auth", "database"])
  })

  it("pins the unassigned bucket last, after the named products", () => {
    // Enough products, with the unassigned run part way through, that the
    // comparator has to actually move it rather than landing there by luck.
    expect(
      getProductKeys([
        makeResult({ product: ["storage"] }),
        makeResult({ product: ["vectors"] }),
        makeResult({ product: [] }),
        makeResult({ product: ["auth"] }),
        makeResult({ product: ["database"] }),
      ])
    ).toEqual(["auth", "database", "storage", "vectors", UNASSIGNED_PRODUCT])
  })

  it("omits the unassigned bucket when every run declares a product", () => {
    expect(getProductKeys([makeResult({ product: ["auth"] })])).toEqual([
      "auth",
    ])
  })
})

describe("getProductResults", () => {
  const results = [
    makeResult({ eval: "multi", product: ["auth", "database"] }),
    makeResult({ eval: "single", product: ["database"] }),
    makeResult({ eval: "none", product: [] }),
  ]

  it("matches a run on any of its products, not just the first", () => {
    expect(getProductResults("auth", results).map((r) => r.eval)).toEqual([
      "multi",
    ])
    expect(getProductResults("database", results).map((r) => r.eval)).toEqual([
      "multi",
      "single",
    ])
  })

  it("treats the unassigned key as runs with no product at all", () => {
    expect(
      getProductResults(UNASSIGNED_PRODUCT, results).map((r) => r.eval)
    ).toEqual(["none"])
  })
})

describe("getEvalIds", () => {
  it("dedupes the runs of one eval across experiments", () => {
    expect(
      getEvalIds([
        makeResult({ eval: "a", experiment: "one" }),
        makeResult({ eval: "a", experiment: "two" }),
        makeResult({ eval: "b", experiment: "one" }),
      ])
    ).toEqual(["a", "b"])
  })

  it("preserves the order it is given rather than re-sorting", () => {
    expect(
      getEvalIds([
        makeResult({ eval: "z" }),
        makeResult({ eval: "a" }),
        makeResult({ eval: "m" }),
      ])
    ).toEqual(["z", "a", "m"])
  })
})

describe("getVisibleExperiments", () => {
  it("dedupes and sorts the experiments present in the runs", () => {
    expect(
      getVisibleExperiments([
        makeResult({ experiment: "codex" }),
        makeResult({ experiment: "claude-code" }),
        makeResult({ experiment: "codex" }),
      ])
    ).toEqual(["claude-code", "codex"])
  })
})

describe("scoreResults", () => {
  it("counts passes against the total", () => {
    expect(
      scoreResults([
        makeResult({ passed: true }),
        makeResult({ passed: false }),
        makeResult({ passed: true }),
      ])
    ).toEqual({ passed: 2, total: 3 })
  })

  it("reports zero of zero for an empty selection", () => {
    expect(scoreResults([])).toEqual({ passed: 0, total: 0 })
  })
})

describe("the results fixture", () => {
  it("parses against the schema and is not empty", () => {
    expect(sortedResults.length).toBeGreaterThan(0)
  })

  it("only carries stages the journey knows about", () => {
    const known = new Set<string>(JOURNEY_STAGES.map((stage) => stage.id))
    const unknown = sortedResults
      .filter((result) => !known.has(result.category))
      .map((result) => result.eval)

    expect(Array.from(new Set(unknown))).toEqual([])
  })

  it("splits runs into with and without skills", () => {
    const counts = EXPERIMENT_SUITES.map(
      (suite) => getSuiteResults(suite).length
    )

    expect(counts.every((count) => count > 0)).toBe(true)
    expect(counts.reduce((a, b) => a + b, 0)).toBe(sortedResults.length)
  })

  it("is in canonical order", () => {
    const resorted = [...sortedResults].sort(sortResults)

    expect(sortedResults.map((r) => r.sourcePath)).toEqual(
      resorted.map((r) => r.sourcePath)
    )
  })

  it("describes each experiment the same way on every one of its runs", () => {
    const byExperiment = new Map<string, Set<string>>()

    for (const result of sortedResults) {
      const seen = byExperiment.get(result.experiment) ?? new Set<string>()
      seen.add(JSON.stringify(result.experimentDisplay ?? null))
      byExperiment.set(result.experiment, seen)
    }

    // getExperimentDisplay picks the first matching run, so a disagreement here
    // would silently change a model's label depending on sort order.
    const inconsistent = Array.from(byExperiment)
      .filter(([, seen]) => seen.size > 1)
      .map(([experiment]) => experiment)

    expect(inconsistent).toEqual([])
  })
})

describe("model summaries", () => {
  const withSkills = { available: ["supabase"], loaded: ["supabase"] }
  const withoutSkills = { available: [], loaded: [] }

  it("pairs an experiment with its without-skills twin", () => {
    const results = [
      makeResult({ experiment: "codex", skills: withSkills }),
      makeResult({
        experiment: "codex-no-skills",
        skills: withoutSkills,
        passed: false,
      }),
      makeResult({ experiment: "claude", skills: withSkills, passed: false }),
    ]

    expect(
      getModelSummaries(results).map((model) => [
        model.key,
        model.withSkills?.experiment,
        model.withoutSkills?.experiment,
      ])
    ).toEqual([
      ["codex", "codex", "codex-no-skills"],
      ["claude", "claude", undefined],
    ])
  })

  it("takes medians and skips runs without timing or tokens", () => {
    const results = [
      makeResult({
        experiment: "codex",
        agentRunDurationMs: 10_000,
        traceUsage: { inputTokens: 900, outputTokens: 100 },
      }),
      makeResult({
        experiment: "codex",
        agentRunDurationMs: 30_000,
        traceUsage: { inputTokens: 2_500, outputTokens: 500 },
      }),
      makeResult({ experiment: "codex", agentRunDurationMs: 0 }),
    ]

    expect(summarizeExperiment("codex", results)).toEqual({
      experiment: "codex",
      passed: 3,
      total: 3,
      medianDurationMs: 20_000,
      medianTokens: 2_000,
    })
  })

  it("falls back to harness usage when the trace has no tokens", () => {
    expect(
      runTokens(
        makeResult({
          usage: [
            {
              model: "a",
              inputTokens: 100,
              outputTokens: 10,
              cacheReadInputTokens: 0,
              cacheWriteInputTokens: 0,
            },
            {
              model: "b",
              inputTokens: 50,
              outputTokens: 5,
              cacheReadInputTokens: 0,
              cacheWriteInputTokens: 0,
            },
          ],
        })
      )
    ).toBe(165)
    expect(runTokens(makeResult())).toBeUndefined()
  })
})
