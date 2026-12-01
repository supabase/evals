import { createLoader } from "nuqs"
import { describe, expect, it } from "vitest"

import {
  selectionQueryKeys,
  selectionQueryParsers,
  suiteQueryKeys,
  suiteQueryParsers,
} from "@/lib/url-state"

const loadSelectionQuery = createLoader(selectionQueryParsers, {
  urlKeys: selectionQueryKeys,
})

describe("selection URL state", () => {
  it("loads the open sheet, selected item, and expanded result row", () => {
    expect(
      loadSelectionQuery(
        "?sheet=eval&item=build-cli-001-bootstrap-app&run=codex%2Fresult.json"
      )
    ).toEqual({
      dimension: "eval",
      key: "build-cli-001-bootstrap-app",
      run: "codex/result.json",
    })
  })
})

const loadSuiteQuery = createLoader(suiteQueryParsers, {
  urlKeys: suiteQueryKeys,
})

describe("suite URL state", () => {
  it("defaults to the with-skills suite", () => {
    expect(loadSuiteQuery("")).toEqual({ suite: "withSkills" })
  })

  it("loads the suite the tabs put in the url", () => {
    expect(loadSuiteQuery("?suite=withoutSkills")).toEqual({
      suite: "withoutSkills",
    })
  })

  it("falls back to the default for a suite it does not know", () => {
    expect(loadSuiteQuery("?suite=nonsense")).toEqual({ suite: "withSkills" })
  })
})
