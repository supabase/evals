import { renderToString } from "react-dom/server"

import { getModelSummaries } from "@/lib/eval-results"

import { Root } from "./root.tsx"

/**
 * Data rows the table body renders: one per agent and model. Derived from the
 * app's own query so `scripts/prerender.ts` can assert an exact count without
 * restating how the table is built.
 */
export const expectedTableRows = getModelSummaries().length

/** Entry for the `dist-ssr` bundle that `scripts/prerender.ts` renders. */
export function render() {
  return renderToString(<Root />)
}
