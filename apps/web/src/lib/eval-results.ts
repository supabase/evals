import { z } from "zod"
import {
  evalResultSchema,
  type EvalResult,
} from "@supabase-evals/core/eval-metadata"
import rawResults from "@/data/eval-results.fixture.json"

/**
 * The exported eval results and the queries the site runs over them. Everything
 * here is plain data: no React, no formatting, no class names.
 */

/** The Supabase developer journey. Every eval is filed under one stage. */
export const JOURNEY_STAGES = [
  {
    id: "build",
    label: "Build",
    description:
      "Tests whether an agent can write strong Supabase code, either directly with tools or through project evals that connect Supabase to a front end.",
  },
  {
    id: "deploy",
    label: "Deploy",
    description:
      "Will measure how well an agent follows Supabase deployment patterns, including declarative schemas and CLI workflows.",
  },
  {
    id: "investigate",
    label: "Investigate",
    description:
      "Tests whether an agent can gather project context, interpret observability data, and identify the underlying issue.",
  },
  {
    id: "resolve",
    label: "Resolve",
    description:
      "Tests whether an agent can turn detected issues into a solution, either by changing project code or using tools such as database.query.",
  },
] as const

export type JourneyStage = (typeof JOURNEY_STAGES)[number]["id"]

/** Bucket key for runs whose eval declares no product. */
export const UNASSIGNED_PRODUCT = "__unassigned_product__"

export const EXPERIMENT_SUITES = ["benchmark", "no-skills"] as const

export type ExperimentSuite = (typeof EXPERIMENT_SUITES)[number]

export type ExperimentDisplay = NonNullable<EvalResult["experimentDisplay"]>

/** An exported result with its optional list fields filled in and its stage validated. */
export type ParsedResult = Omit<EvalResult, "product" | "topic"> & {
  category: JourneyStage | "unknown"
  product: string[]
  topic: string[]
  primaryCategory: string
}

export type CheckResult = NonNullable<ParsedResult["checks"]>[number]
export type DocsCall = NonNullable<ParsedResult["docs"]>["calls"][number]

const stageIndex = new Map<string, number>(
  JOURNEY_STAGES.map((stage, index) => [stage.id, index])
)

function parseResult(result: EvalResult): ParsedResult {
  const category = result.stage ?? "unknown"
  const isKnownStage = JOURNEY_STAGES.some((stage) => stage.id === category)
  const product = result.product ?? []
  const topic = result.topic ?? []

  return {
    ...result,
    category: isKnownStage ? (category as JourneyStage) : "unknown",
    product,
    topic,
    primaryCategory: topic[0] ?? "uncategorized",
  }
}

/** Canonical order: journey stage, then topic, then eval id. */
export function sortResults(a: ParsedResult, b: ParsedResult) {
  const categoryDelta =
    (stageIndex.get(a.category) ?? Number.MAX_SAFE_INTEGER) -
    (stageIndex.get(b.category) ?? Number.MAX_SAFE_INTEGER)

  return (
    categoryDelta ||
    a.primaryCategory.localeCompare(b.primaryCategory) ||
    a.eval.localeCompare(b.eval)
  )
}

/** Every exported run, in canonical order. Parsed once at import. */
export const sortedResults: ParsedResult[] = z
  .array(evalResultSchema)
  .parse(rawResults)
  .map(parseResult)
  .sort(sortResults)

export function getVisibleExperiments(sourceResults: ParsedResult[]) {
  return Array.from(
    new Set(sourceResults.map((result) => result.experiment))
  ).sort((a, b) => a.localeCompare(b))
}

/** The runs shown when the results view is set to with or without skills. */
export function getSuiteResults(
  suite: ExperimentSuite,
  sourceResults = sortedResults
) {
  return sourceResults.filter(
    (result) =>
      (result.skills?.available.length === 0) === (suite === "no-skills")
  )
}

export function getExperimentDisplay(experiment: string) {
  return sortedResults.find((result) => result.experiment === experiment)
    ?.experimentDisplay
}

export function getExperimentRationale(
  experiment: string,
  sourceResults = sortedResults
) {
  return sourceResults.find((result) => result.experiment === experiment)
    ?.experimentRationale
}

export function getExperimentResults(
  experiment: string,
  sourceResults = sortedResults
) {
  return sourceResults.filter((result) => result.experiment === experiment)
}

/**
 * When each experiment was uploaded, newest first. Only the with-skills runs
 * count, so a model and its without-skills twin share one entry.
 */
export function getExperimentUploadDates(
  sourceResults = getSuiteResults("benchmark")
) {
  return getVisibleExperiments(sourceResults)
    .flatMap((experiment) => {
      const createdAt = getExperimentResults(experiment, sourceResults)[0]
        ?.experimentCreatedAt
      return createdAt ? [{ experiment, createdAt }] : []
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

/** The newest experiment upload date, shown as the site's last run. */
export function getLastRunDate(sourceResults?: ParsedResult[]) {
  return getExperimentUploadDates(sourceResults)[0]?.createdAt
}

export function getProductKeys(sourceResults: ParsedResult[]) {
  const keys = new Set<string>()

  for (const result of sourceResults) {
    if (result.product.length) {
      result.product.forEach((product) => keys.add(product))
    } else {
      keys.add(UNASSIGNED_PRODUCT)
    }
  }

  return Array.from(keys).sort((a, b) => {
    if (a === UNASSIGNED_PRODUCT) return 1
    if (b === UNASSIGNED_PRODUCT) return -1
    return a.localeCompare(b)
  })
}

export function getProductResults(
  product: string,
  sourceResults: ParsedResult[]
) {
  return sourceResults.filter((result) =>
    product === UNASSIGNED_PRODUCT
      ? result.product.length === 0
      : result.product.includes(product)
  )
}

export function getStageResults(
  category: JourneyStage,
  sourceResults: ParsedResult[]
) {
  return sourceResults.filter((result) => result.category === category)
}

export function getEvalResults(evalId: string, sourceResults: ParsedResult[]) {
  return sourceResults.filter((result) => result.eval === evalId)
}

/** Eval ids in the canonical order of `sourceResults` (journey stage, then topic, then id). */
export function getEvalIds(sourceResults: ParsedResult[]) {
  return Array.from(new Set(sourceResults.map((result) => result.eval)))
}

export function scoreResults(sourceResults: ParsedResult[]) {
  const passed = sourceResults.filter((result) => result.passed).length

  return {
    passed,
    total: sourceResults.length,
  }
}

/** Whether an experiment's runs had no skills available. */
export function isWithoutSkillsExperiment(
  experiment: string,
  sourceResults = sortedResults
) {
  return getExperimentResults(experiment, sourceResults).some(
    (result) => result.skills?.available.length === 0
  )
}

/** One experiment's runs reduced to the figures the results table shows. */
export type ExperimentSummary = {
  experiment: string
  passed: number
  total: number
  /** Median agent time per run, over runs that report one. */
  medianDurationMs?: number
  /** Median input plus output tokens per run, over runs that report them. */
  medianTokens?: number
}

/** An agent and model, with its experiments with and without skills side by side. */
export type ModelSummary = {
  key: string
  withSkills?: ExperimentSummary
  withoutSkills?: ExperimentSummary
}

/** The middle value, or undefined for an empty set. */
export function median(values: number[]) {
  if (!values.length) return undefined
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2
}

/** Tokens a run used: the Braintrust trace total, else the harness total. */
export function runTokens(result: ParsedResult) {
  if (result.traceUsage) {
    return result.traceUsage.inputTokens + result.traceUsage.outputTokens
  }

  if (result.usage?.length) {
    return result.usage.reduce(
      (total, entry) => total + entry.inputTokens + entry.outputTokens,
      0
    )
  }

  return undefined
}

/** A set of runs reduced to the figures a results row shows. */
export function summarizeRuns(runs: ParsedResult[]) {
  return {
    // 0 means the agent time is unknown, so it is left out rather than counted.
    medianDurationMs: median(
      runs.flatMap((run) =>
        run.agentRunDurationMs ? [run.agentRunDurationMs] : []
      )
    ),
    medianTokens: median(
      runs.flatMap((run) => {
        const tokens = runTokens(run)
        return tokens === undefined ? [] : [tokens]
      })
    ),
  }
}

export function summarizeExperiment(
  experiment: string,
  sourceResults = sortedResults
): ExperimentSummary {
  const runs = getExperimentResults(experiment, sourceResults)

  return {
    experiment,
    ...scoreResults(runs),
    // 0 means the agent time is unknown, so it is left out rather than counted.
    medianDurationMs: median(
      runs.flatMap((run) =>
        run.agentRunDurationMs ? [run.agentRunDurationMs] : []
      )
    ),
    medianTokens: median(
      runs.flatMap((run) => {
        const tokens = runTokens(run)
        return tokens === undefined ? [] : [tokens]
      })
    ),
  }
}

/**
 * The fetch script names an experiment's without-skills twin
 * `<experiment>-no-skills`, so dropping the suffix pairs the two.
 */
const WITHOUT_SKILLS_SUFFIX = "-no-skills"

function passRate(summary?: ExperimentSummary) {
  return summary?.total ? summary.passed / summary.total : -1
}

/** One row per agent and model, best with-skills pass rate first. */
export function getModelSummaries(sourceResults = sortedResults) {
  const models = new Map<string, ModelSummary>()

  for (const experiment of getVisibleExperiments(sourceResults)) {
    const withoutSkills = isWithoutSkillsExperiment(experiment, sourceResults)
    const key =
      withoutSkills && experiment.endsWith(WITHOUT_SKILLS_SUFFIX)
        ? experiment.slice(0, -WITHOUT_SKILLS_SUFFIX.length)
        : experiment
    const model = models.get(key) ?? { key }
    model[withoutSkills ? "withoutSkills" : "withSkills"] = summarizeExperiment(
      experiment,
      sourceResults
    )
    models.set(key, model)
  }

  return Array.from(models.values()).sort(
    (a, b) =>
      passRate(b.withSkills) - passRate(a.withSkills) ||
      passRate(b.withoutSkills) - passRate(a.withoutSkills) ||
      a.key.localeCompare(b.key)
  )
}
