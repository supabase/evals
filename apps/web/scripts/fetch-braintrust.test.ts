import { test } from "vitest"
import assert from "node:assert/strict"
import {
  assemble,
  attachRationales,
  createBraintrustRequest,
  fetchExperiments,
  loadBenchmarkPins,
  publicationPins,
  retryAfterMs,
  validateRunCounts,
} from "./fetch-braintrust.ts"

const id = "63331944-8a8c-4396-8add-d6fbe88f80d3"
const experiment: Parameters<typeof assemble>[0][number] = {
  id,
  created: "2026-10-28T18:53:01.928Z",
  metadata: {
    experiment: "example",
    expected_runs: 1,
    agent: "codex",
    model_provider: "openai",
    model_id: "gpt-6.1-sol",
  },
}
const root: Parameters<typeof assemble>[1][number] = {
  id: "root",
  experiment_id: id,
  root_span_id: "trace",
  input: "Prompt",
  metadata: {
    eval: "example-eval",
    run: 1,
    source_path: "benchmark/example/example-eval/run-1/result.json",
    interface: "mcp",
    eval_suite: "benchmark",
  },
  scores: { passed: 0 },
  metrics: {},
}
const score: Parameters<typeof assemble>[2][number] = {
  id: "score",
  experiment_id: id,
  root_span_id: "trace",
  span_attributes: { name: "passed" },
  scores: { passed: 0 },
  output: [{ name: "check", passed: false }],
  metrics: {},
}
const task: Parameters<typeof assemble>[2][number] = {
  id: "task",
  experiment_id: id,
  root_span_id: "trace",
  span_attributes: { name: "task" },
  scores: null,
  metrics: { duration: 1.25 },
}
const usage: Parameters<typeof assemble>[3][number] = {
  experiment_id: id,
  root_span_id: "trace",
  input_tokens: 12,
  output_tokens: 3,
}
const pins = new Map([
  [id, { name: "example", scenarios: new Set(["example-eval"]) }],
])
const make = (roots = [root], children = [score, task], usages = [usage]) =>
  assemble([experiment], roots, children, usages, pins)

test("benchmark pins cover every scenario and reference existing experiments", async () => {
  await loadBenchmarkPins()
})

const pair = { withSkills: "example", withoutSkills: "baseline" }

test("carries the pinned experiment's rationale into published results", () => {
  const rationale = {
    summary: ["A ", { text: "model", url: "https://example.com" }, "."],
  }
  const withoutSkills = "d2e33ddc-64f1-4392-892c-d4db9f3d0146"
  const entries = [{ ...pair, rationale }]
  const [pinned, unskilled] = attachRationales(
    [
      experiment,
      {
        ...experiment,
        id: withoutSkills,
        metadata: { ...experiment.metadata, experiment: "baseline" },
      },
    ],
    entries
  )
  assert.deepEqual(unskilled.rationale, rationale)
  const [result] = assemble([pinned], [root], [score, task], [usage], pins)
  assert.deepEqual(result.experimentRationale, rationale)
  assert.equal(result.experimentCreatedAt, experiment.created)
  assert.throws(() => attachRationales([experiment], []), /Missing rationale/)
})

test("requires a pin for each scenario and variant outside partial mode", () => {
  const entry = { ...pair, rationale: { summary: ["A model."] } }
  const manifest = { one: { example: id } }
  assert.throws(
    () => publicationPins(manifest, [entry], ["one"]),
    /Missing pin: one\/baseline/
  )
  assert.throws(() => publicationPins({}, [entry], ["one"]), /Missing pin/)
  assert.throws(
    () => publicationPins(manifest, [entry, entry], ["one"], true),
    /distinct/
  )
  assert.throws(
    () => publicationPins(manifest, [entry], ["other"]),
    /Unknown scenario/
  )
  assert.throws(
    () =>
      publicationPins({ one: { example: id, baseline: id } }, [entry], ["one"]),
    /Conflicting/
  )
  assert.equal(publicationPins(manifest, [entry], ["one"], true).size, 1)
})

test("replaces one scenario without mixing attempts or usage from the old experiment", () => {
  const fresh = "d2e33ddc-64f1-4392-892c-d4db9f3d0146"
  const selected = publicationPins(
    { "example-eval": { example: fresh }, other: { example: id } },
    [{ ...pair, rationale: { summary: ["Example"] } }],
    ["example-eval", "other"],
    true
  )
  const other = {
    ...root,
    id: "other",
    root_span_id: "other",
    metadata: {
      ...root.metadata,
      eval: "other",
      source_path: "benchmark/example/other/run-1/result.json",
    },
  }
  const spans = [score, task]
  const rows: (typeof root)[] = [
    root,
    other,
    { ...root, experiment_id: fresh, scores: { passed: 1 } },
  ]
  const children: (typeof score)[] = [
    ...spans,
    ...spans.map((s) => ({ ...s, id: s.id + "2", root_span_id: "other" })),
    { ...task, experiment_id: fresh },
    { ...score, experiment_id: fresh, scores: { passed: 1 } },
  ]
  const experiments = [experiment, { ...experiment, id: fresh }]
  const results = assemble(
    experiments,
    rows,
    children,
    [usage, { ...usage, experiment_id: fresh, input_tokens: 42 }],
    selected
  )
  assert.deepEqual(
    results.map((r) => [r.eval, r.passed, r.traceUsage?.inputTokens]),
    [
      ["example-eval", true, 42],
      ["other", false, undefined],
    ]
  )
  assert.throws(
    () =>
      assemble(
        experiments,
        rows.slice(0, 2),
        children.slice(0, 4),
        [],
        selected
      ),
    /Incomplete/
  )
})

test("joins failed runs, scorer checks, task duration, and trace usage", () => {
  const [result] = make()
  assert.equal(result.passed, false)
  assert.deepEqual(result.checks, score.output)
  assert.equal(result.agentRunDurationMs, 1250)
  assert.deepEqual(result.traceUsage, { inputTokens: 12, outputTokens: 3 })
})
test("rejects missing, duplicate, and orphaned spans and incomplete sample sets", () => {
  assert.throws(() => make([root], [score]), /Missing or inconsistent/)
  assert.throws(() => make([root], [score, score, task]), /Duplicate child/)
  assert.throws(
    () => make([root], [score, task], [{ ...usage, root_span_id: "other" }]),
    /Orphaned/
  )
  assert.throws(() => make([]), /no results/)
})
test("keeps unavailable usage absent", () => {
  assert.equal(
    make([root], [score, task], [{ ...usage, input_tokens: null }])[0]
      .traceUsage,
    undefined
  )
})

test("follows response cursors and rejects repeated cursors", async () => {
  const { query } = await import("./fetch-braintrust.ts")
  const { z } = await import("zod")
  const calls: string[] = []
  const request = async (_url: string | URL, options?: RequestInit) => {
    calls.push(JSON.parse(String(options?.body)).query)
    const headers = new Headers()
    if (calls.length === 1) headers.set("x-bt-cursor", "next")
    return new Response(JSON.stringify({ data: [calls.length] }), { headers })
  }
  assert.deepEqual(await query(request, "SELECT x LIMIT 1", z.number()), [1, 2])
  assert.match(calls[1], /OFFSET 'next'/)
  const repeated = async () =>
    new Response(JSON.stringify({ data: [] }), {
      headers: { "x-bt-cursor": "same" },
    })
  await assert.rejects(
    query(repeated, "SELECT x", z.number()),
    /repeated cursor/
  )
})

test("bounds aggregate batches and pages a large experiment", async () => {
  const { fetchUsage } = await import("./fetch-braintrust.ts")
  const second = "d2e33ddc-64f1-4392-892c-d4db9f3d0146"
  const experiments = [experiment, { ...experiment, id: second }]
  const roots = [
    ...Array.from({ length: 999 }, () => ({ ...root, experiment_id: id })),
    { ...root, experiment_id: second },
  ]
  const calls: string[] = []
  const request = async (_url: string | URL, options?: RequestInit) => {
    calls.push(JSON.parse(String(options?.body)).query)
    return new Response(JSON.stringify({ data: [] }))
  }
  await fetchUsage(request, experiments, roots)
  assert.equal(calls.length, 2)
  assert.match(calls[0], /LIMIT 1000$/)
  assert.match(calls[1], /LIMIT 2$/)
  calls.length = 0
  await fetchUsage(
    request,
    [experiment],
    Array.from({ length: 1000 }, () => ({ ...root, experiment_id: id }))
  )
  assert.equal(calls.length, 1)
  assert.match(calls[0], /SELECT id, experiment_id, root_span_id, metrics/)
  assert.match(calls[0], /ORDER BY _pagination_key DESC LIMIT 1000$/)
})

test.each([
  ["the same experiment", experiment.metadata.experiment],
  ["different experiments", "second"],
])("rejects unequal run counts across %s", async (_, name) => {
  const threeRuns = {
    ...experiment,
    id: crypto.randomUUID(),
    metadata: { ...experiment.metadata, experiment: name, expected_runs: 3 },
  }
  const pinned = new Map([
    ...pins,
    [threeRuns.id, { name, scenarios: new Set(["second-eval"]) }],
  ])
  const projectId = crypto.randomUUID()
  const request = async () =>
    Response.json({ objects: [experiment, threeRuns] })

  await assert.rejects(
    fetchExperiments(request, projectId, pinned),
    /Inconsistent run count/
  )

  const partial = await fetchExperiments(request, projectId, pinned, true)
  assert.equal(partial.length, 2)
})

test("allows partial publications only when requested", () => {
  const partial = {
    ...experiment,
    metadata: { ...experiment.metadata, expected_runs: undefined },
  }
  assert.throws(() => validateRunCounts([partial]), /Missing expected_runs/)
  assert.doesNotThrow(() => validateRunCounts([partial], true))
  assert.throws(
    () => assemble([partial], [root], [score, task], [usage], pins),
    /Incomplete/
  )
  const results = assemble(
    [partial],
    [root],
    [score, task],
    [usage],
    pins,
    true
  )
  assert.equal(results.length, 1)
  assert.throws(() => assemble([partial], [], [], [], pins, true), /no results/)
  assert.throws(
    () => assemble([partial], [root], [score], [], pins, true),
    /Missing or inconsistent/
  )
  assert.throws(
    () => assemble([partial], [root, root], [score, task], [], pins, true),
    /Duplicate/
  )
})

test("identifies invalid results", () => {
  assert.throws(
    () => make([{ ...root, metadata: { ...root.metadata, stage: "invalid" } }]),
    /Invalid result .*\/trace/
  )
})

test.each([
  ["agent", "opencode"],
  ["model_provider", "vercel"],
  ["model_id", "gpt-6-luna"],
  ["reasoning_effort", "high"],
  ["reasoning_effort", undefined],
])(
  "rejects conflicting %s across pins for one experiment",
  async (field, value) => {
    const fresh = crypto.randomUUID()
    const selected = new Map(pins)
    selected.set(fresh, { name: "example", scenarios: new Set(["other"]) })
    const metadata = { ...experiment.metadata, reasoning_effort: "medium" }
    const objects = [
      { ...experiment, metadata },
      { ...experiment, id: fresh, metadata: { ...metadata, [field]: value } },
    ]
    await assert.rejects(
      fetchExperiments(
        async () => Response.json({ objects }),
        crypto.randomUUID(),
        selected
      ),
      new RegExp(`example.*${field}.*${id}.*${fresh}`)
    )
  }
)

test("splits large manifests across requests without dropping experiments", async () => {
  const manifest = new Map(pins)
  for (let i = 0; i < 275; i++)
    manifest.set(crypto.randomUUID(), {
      name: experiment.metadata.experiment,
      scenarios: new Set(["example-eval"]),
    })
  const results = await fetchExperiments(
    async (url) => {
      const request = new URL(url)
      assert.ok(request.href.length < 8192)
      return Response.json({
        objects: request.searchParams
          .getAll("ids")
          .map((id) => ({ ...experiment, id })),
      })
    },
    crypto.randomUUID(),
    manifest
  )
  assert.equal(results.length, manifest.size)
})

test("fetches only pinned experiments and validates their identities", async () => {
  const secondId = "d2e33ddc-64f1-4392-892c-d4db9f3d0146"
  const pinned = new Map([
    ...pins,
    [secondId, { name: "second", scenarios: new Set(["example-eval"]) }],
  ])
  const projectId = "448cc19e-afdf-4e96-b92a-6e02522603a0"
  let requested: URL | undefined
  const request = async (url: string | URL) => {
    requested = new URL(url)
    return Response.json({
      objects: [
        {
          ...experiment,
          id: secondId,
          metadata: { ...experiment.metadata, experiment: "second" },
        },
        experiment,
      ],
    })
  }
  const result = await fetchExperiments(request, projectId, pinned)
  assert.equal(result.length, 2)
  assert.deepEqual(requested?.searchParams.getAll("ids"), [id, secondId])
  assert.equal(requested?.searchParams.get("project_id"), projectId)
  await assert.rejects(
    fetchExperiments(
      async () => Response.json({ objects: [experiment] }),
      projectId,
      pinned
    ),
    /Missing pinned experiments: second/
  )
  await assert.rejects(
    fetchExperiments(
      async () =>
        Response.json({
          objects: [
            {
              ...experiment,
              metadata: { ...experiment.metadata, experiment: "wrong" },
            },
          ],
        }),
      projectId,
      pins
    ),
    /Unexpected experiment/
  )
})

test("retries rate limits and server errors but not other client errors", async () => {
  let attempts = 0
  const signals: (AbortSignal | null | undefined)[] = []
  const fetcher: typeof fetch = async (_url, options) => {
    signals.push(options?.signal)
    const status = [429, 503, 200][attempts++]
    return new Response(null, { status })
  }
  const request = createBraintrustRequest({}, fetcher)
  assert.equal((await request("https://example.com")).status, 200)
  assert.equal(attempts, 3)
  assert.notEqual(signals[0], signals[1])

  attempts = 0
  const denied = createBraintrustRequest({}, async () => {
    attempts++
    return new Response(null, { status: 403 })
  })
  await assert.rejects(denied("https://example.com"), /403/)
  assert.equal(attempts, 1)
}, 10000)

test("retries network errors and timeouts", async () => {
  for (const failure of [
    new TypeError("fetch failed"),
    new DOMException("Timed out", "TimeoutError"),
  ]) {
    let attempts = 0
    const request = createBraintrustRequest({}, async () => {
      if (++attempts === 1) throw failure
      return new Response(null, { status: 200 })
    })
    assert.equal((await request("https://example.com")).status, 200)
    assert.equal(attempts, 2)
  }
}, 10000)

test("parses Retry-After seconds and HTTP dates", () => {
  const now = Date.parse("2026-10-30T16:00:00Z")
  assert.equal(retryAfterMs("2", now), 2000)
  assert.equal(retryAfterMs("Fri, 30 Oct 2026 16:00:03 GMT", now), 3000)
  assert.equal(retryAfterMs("Fri, 30 Oct 2026 15:59:59 GMT", now), 0)
  assert.equal(retryAfterMs("invalid", now), 0)
})

test("does not retry before a long Retry-After", async () => {
  let attempts = 0
  const request = createBraintrustRequest({}, async () => {
    attempts++
    return new Response(null, { status: 429, headers: { "Retry-After": "60" } })
  })
  await assert.rejects(request("https://example.com"), /Retry-After exceeds/)
  assert.equal(attempts, 1)
})
