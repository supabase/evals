import { UNASSIGNED_PRODUCT, type ExperimentDisplay } from "@/lib/eval-results"

/** Turning ids from the exported results into the labels the site shows. */

export const AGENT_LABELS = {
  "ai-sdk": "AI SDK",
  "claude-code": "Claude Code",
  codex: "Codex",
  grok: "Grok Build",
  opencode: "OpenCode",
} satisfies Record<ExperimentDisplay["agent"], string>

const PRODUCT_LABELS: Record<string, string> = {
  auth: "Auth",
  cron: "Cron",
  "data-api": "Data API",
  database: "Database",
  "edge-functions": "Edge Functions",
  queues: "Queues",
  realtime: "Realtime",
  storage: "Storage",
  vectors: "Vectors",
}

function capitalize(value: string) {
  return value ? `${value[0].toUpperCase()}${value.slice(1)}` : value
}

function formatAnthropicModel(modelId: string) {
  const modelParts = modelId
    .replace(/^claude-/, "")
    .replace(/-\d{8}$/, "")
    .split("-")
  const [family = "", ...versionParts] = modelParts

  if (!family || versionParts.length === 0) {
    return modelId
  }

  return `${capitalize(family)} ${versionParts.join(".")}`
}

function formatOpenAiModel(modelId: string) {
  if (!modelId.startsWith("gpt-")) {
    return modelId
  }

  const suffix = modelId.slice("gpt-".length)
  const match = /^(\d+(?:[.-]\d+)*)(?:-(.+))?$/.exec(suffix)
  if (!match) {
    return modelId.toUpperCase()
  }

  const [, version, variant] = match
  return [`GPT-${version.replaceAll("-", ".")}`, variant?.replaceAll("-", " ")]
    .filter(Boolean)
    .join(" ")
}

function formatMoonshotaiModel(modelId: string) {
  return modelId.split("-").map(capitalize).join(" ")
}

/** `qwen4-35b-a3b` → `Qwen 4 35B A3B`. */
function formatAlibabaModel(modelId: string) {
  return modelId
    .replace(/^qwen(?=\d)/, "qwen-")
    .split("-")
    .map((part) => (/\d/.test(part) ? part.toUpperCase() : capitalize(part)))
    .join(" ")
}

function formatSpacexaiModel(modelId: string) {
  return modelId.split("-").map(capitalize).join(" ")
}

function formatModel(display: ExperimentDisplay) {
  // opencode ids are AI Gateway `vendor/model` slugs; format just the model part.
  const modelId = display.modelId.replace(/^[a-z-]+\//, "")
  switch (display.modelProvider) {
    case "alibaba":
      return formatAlibabaModel(modelId)
    case "anthropic":
      return formatAnthropicModel(modelId)
    case "openai":
      return formatOpenAiModel(modelId)
    case "moonshotai":
      return formatMoonshotaiModel(modelId)
    case "spacexai":
      return formatSpacexaiModel(modelId)
  }
}

export function formatModelLabel(display: ExperimentDisplay) {
  return [
    formatModel(display),
    display.reasoningEffort ? `(${display.reasoningEffort})` : "",
  ]
    .filter(Boolean)
    .join(" ")
}

/** Agent and model together, for row headers and the sheet title. */
export function formatExperimentLabel(
  display: ExperimentDisplay | undefined,
  fallback: string
) {
  if (!display) {
    return fallback
  }

  return `${AGENT_LABELS[display.agent]} / ${formatModelLabel(display)}`
}

/** Model alone, for column headers where the agent sits in the caption. */
export function formatModelColumnLabel(
  display: ExperimentDisplay | undefined,
  fallback: string
) {
  if (!display) {
    return fallback
  }

  return formatModelLabel(display)
}

/** Upper-cases short words so acronyms like "rls" and "api" read correctly. */
export function formatTagLabel(value: string) {
  return value
    .split(" ")
    .map((part) => (part.length <= 3 ? part.toUpperCase() : part))
    .join(" ")
}

export function formatProductLabel(value: string) {
  if (value === UNASSIGNED_PRODUCT) {
    return "Unassigned"
  }

  return PRODUCT_LABELS[value] ?? formatTagLabel(value)
}

/** `build-cli-002-declarative-schema` reads as `cli 002: declarative schema`. */
export function formatEvalName(evalId: string) {
  const [, subcategory, sequence, ...slug] = evalId.split("-")
  const readableSlug = slug.join(" ")

  if (!subcategory || !sequence || !readableSlug) {
    return evalId.replaceAll("-", " ")
  }

  return `${subcategory} ${sequence}: ${readableSlug}`
}
