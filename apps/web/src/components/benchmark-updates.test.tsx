import { renderToStaticMarkup } from "react-dom/server"
import { expect, test } from "vitest"

import { changelog } from "@/data/changelog"
import { BenchmarkUpdates } from "./benchmark-updates"

test("groups updates by date, newest first", () => {
  const dates = changelog.map(({ date }) => date)
  expect(dates).toEqual([...new Set(dates)].sort().reverse())
})

test("shows the three most recent updates by default", () => {
  const html = renderToStaticMarkup(<BenchmarkUpdates />)
  for (const [index, { date }] of changelog.entries()) {
    expect(html.includes(`dateTime="${date}"`)).toBe(index < 3)
  }
  expect(html.includes("Show all updates")).toBe(changelog.length > 3)
})
