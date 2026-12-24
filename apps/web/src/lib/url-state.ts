import { parseAsString, parseAsStringLiteral, type UrlKeys } from "nuqs"

import { GROUP_BY_OPTIONS } from "@/lib/dimensions"

export const selectionQueryParsers = {
  dimension: parseAsStringLiteral(GROUP_BY_OPTIONS),
  key: parseAsString,
  run: parseAsString,
}

export const selectionQueryKeys = {
  dimension: "sheet",
  key: "item",
  run: "run",
} satisfies UrlKeys<typeof selectionQueryParsers>

/** Which suite the results table is showing. */
export const SUITE_OPTIONS = ["withSkills", "withoutSkills"] as const

export type SuiteOption = (typeof SUITE_OPTIONS)[number]

export const suiteQueryParsers = {
  suite: parseAsStringLiteral(SUITE_OPTIONS).withDefault("withSkills"),
}

export const suiteQueryKeys = {
  suite: "suite",
} satisfies UrlKeys<typeof suiteQueryParsers>
