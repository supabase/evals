import { type ReactNode } from "react"
import { useQueryStates } from "nuqs"

import { LastRun } from "@/components/last-run"
import { ExperimentLabel } from "@/components/results/experiment-label"
import { ExperimentRationaleTooltip } from "@/components/results/experiment-rationale-tooltip"
import { SelectionSheet } from "@/components/results/selection-sheet"
import {
  activateOnKeyDown,
  clickableTableItemClassName,
  formatDuration,
  formatTokenCount,
  passRateClassName,
  scoreLabel,
  tableHeadCellClassName,
} from "@/components/results/table-shared"
import { Sheet } from "@/components/ui/sheet"
import {
  Tabs,
  TabsContent,
  TabsIndicator,
  TabsList,
  TabsTrigger,
} from "@/components/ui/tabs"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import {
  DIMENSIONS,
  tableSelection,
  type TableSelection,
} from "@/lib/dimensions"
import {
  getModelSummaries,
  type ExperimentSummary,
  type ParsedResult,
} from "@/lib/eval-results"
import {
  selectionQueryKeys,
  selectionQueryParsers,
  suiteQueryKeys,
  suiteQueryParsers,
  type SuiteOption,
} from "@/lib/url-state"
import { cn } from "@/lib/utils"

const SUITES = [
  { id: "withSkills", label: "With skills" },
  { id: "withoutSkills", label: "Without skills" },
] as const satisfies readonly { id: SuiteOption; label: string }[]

type Metric = {
  id: "score" | "duration" | "tokens"
  label: string
  tooltip: string
}

const METRICS: Metric[] = [
  {
    id: "duration",
    label: "Avg time / run",
    tooltip: "Median agent time per run, across every eval this model ran",
  },
  {
    id: "tokens",
    label: "Avg tokens / run",
    tooltip:
      "Median input and output tokens per run, across every eval this model ran",
  },
  {
    id: "score",
    label: "Score",
    tooltip: "Share of runs that passed",
  },
]

/** Header text with an optional tooltip for the full story. */
function TableHeaderLabel({
  children,
  tooltip,
  className,
}: {
  children: ReactNode
  tooltip?: ReactNode
  className?: string
}) {
  const label = (
    <span className={cn("block truncate", className)}>{children}</span>
  )

  if (!tooltip) {
    return label
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>{label}</TooltipTrigger>
      <TooltipContent side="top">{tooltip}</TooltipContent>
    </Tooltip>
  )
}

const emptyValue = <span className="text-muted-foreground/50">—</span>

function MetricValue({
  metric,
  summary,
}: {
  metric: Metric["id"]
  summary?: ExperimentSummary
}) {
  if (!summary) return emptyValue

  if (metric === "score") {
    const label = scoreLabel(summary.passed, summary.total)
    if (!label) return emptyValue

    return (
      <span
        title={`${summary.passed} of ${summary.total} runs passed`}
        className={cn(
          "font-mono text-xs font-medium",
          passRateClassName((summary.passed / summary.total) * 100)
        )}
      >
        {label}
      </span>
    )
  }

  const value =
    metric === "duration"
      ? summary.medianDurationMs !== undefined &&
        formatDuration(summary.medianDurationMs)
      : summary.medianTokens !== undefined &&
        formatTokenCount(summary.medianTokens)

  if (!value) return emptyValue

  return (
    <span className="font-mono text-xs text-muted-foreground">{value}</span>
  )
}

function passRate(summary?: ExperimentSummary) {
  return summary?.total ? summary.passed / summary.total : -1
}

/**
 * The results table: one row per agent and model, with its score, time and
 * token use for the suite the tabs select. Clicking a row, or its score, opens
 * that experiment's detail sheet.
 */
export function ResultsTable({
  sourceResults,
}: {
  sourceResults: ParsedResult[]
}) {
  const models = getModelSummaries(sourceResults)
  const [{ suite }, setSuiteQuery] = useQueryStates(suiteQueryParsers, {
    urlKeys: suiteQueryKeys,
  })
  const [selectionQuery, setSelectionQuery] = useQueryStates(
    selectionQueryParsers,
    { urlKeys: selectionQueryKeys }
  )

  // Time and tokens only earn a column once some run in this suite reports them.
  const summaries = models.flatMap((model) => model[suite] ?? [])
  const metrics = METRICS.filter(
    (metric) =>
      metric.id === "score" ||
      summaries.some((summary) =>
        metric.id === "duration"
          ? summary.medianDurationMs !== undefined
          : summary.medianTokens !== undefined
      )
  )
  // Best pass rate in the suite on show, so each tab reads as its own ranking.
  const rows = [...models].sort(
    (a, b) =>
      passRate(b[suite]) - passRate(a[suite]) || a.key.localeCompare(b.key)
  )

  const selection: TableSelection | null =
    selectionQuery.dimension && selectionQuery.key
      ? {
          dimension: selectionQuery.dimension,
          key: selectionQuery.key,
        }
      : null

  const selectExperiment = (experiment: string) => {
    const nextSelection = tableSelection(DIMENSIONS.model, experiment)

    void setSelectionQuery({
      dimension: nextSelection.dimension,
      key: nextSelection.key,
      run: null,
    })
  }

  return (
    <Sheet
      open={selection !== null}
      onOpenChange={(open) => {
        if (!open) void setSelectionQuery(null)
      }}
    >
      <Tabs
        value={suite}
        onValueChange={(value) =>
          void setSuiteQuery({ suite: value as SuiteOption })
        }
        className="group/suite-tabs grid grid-cols-1 tab-flares sm:grid-cols-[minmax(0,1fr)_auto]"
      >
        {/* A grid, so the last run can sit beside the tabs on the card's top
            border and drop below the table when the row is too narrow. */}
        <TabsList
          aria-label="Results"
          className="relative z-1 -mb-px min-w-0 overflow-x-auto border-b-0 has-focus-visible:z-2 has-[[data-tab-indicator]]:after:hidden"
        >
          {SUITES.map((entry) => (
            <TabsTrigger
              key={entry.id}
              value={entry.id}
              className="relative z-1 shrink-0 rounded-md py-2 whitespace-nowrap"
            >
              <span className="block px-3">{entry.label}</span>
            </TabsTrigger>
          ))}
          <TabsIndicator
            className={cn(
              "top-0 h-auto rounded-t-lg border border-b-0 border-border bg-card",
              "before:absolute before:bottom-0 before:-left-2 before:size-2",
              "before:transition-opacity before:duration-150 motion-reduce:before:transition-none",
              "group-has-[[role=tab]:first-child[data-state=active]]/suite-tabs:before:opacity-0",
              "before:bg-(image:--tab-flare-left)",
              "after:absolute after:-right-2 after:bottom-0 after:size-2",
              "after:bg-(image:--tab-flare-right)"
            )}
          />
        </TabsList>
        <div className="order-last mt-3 sm:order-none sm:mt-0 sm:self-start sm:justify-self-end">
          <LastRun />
        </div>
        {/*
          The Card styles from the Supabase monorepo
          (packages/ui/src/components/shadcn/ui/card.tsx), with `bg-card`
          standing in for its `bg-surface-100`.
        */}
        <TabsContent
          value={suite}
          className={cn(
            "mt-0 overflow-hidden rounded-lg border bg-card text-card-foreground shadow-xs sm:col-span-2",
            // The first tab sits flush with this corner, so the card squares
            // off there and the two read as one shape.
            "group-has-[[role=tab]:first-child[data-state=active]]/suite-tabs:rounded-tl-none"
          )}
        >
          <div className="overflow-x-auto">
            {rows.length ? (
              <table className="w-full min-w-[640px] border-collapse text-[13px]">
                <thead className="bg-secondary/45 text-muted-foreground">
                  <tr>
                    <th
                      scope="col"
                      className={cn(
                        tableHeadCellClassName,
                        "w-64 border-r px-3 py-2"
                      )}
                    >
                      Agent
                    </th>
                    {metrics.map((metric) => (
                      <th
                        key={metric.id}
                        scope="col"
                        className={cn(
                          tableHeadCellClassName,
                          "px-3 py-2 text-right"
                        )}
                      >
                        <TableHeaderLabel tooltip={metric.tooltip}>
                          {metric.label}
                        </TableHeaderLabel>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="[&>tr:last-child>td]:border-b-0 [&>tr:last-child>th]:border-b-0">
                  {rows.map((model) => {
                    const summary = model[suite]
                    const primary =
                      summary ?? model.withSkills ?? model.withoutSkills
                    if (!primary) return null

                    return (
                      <tr
                        key={model.key}
                        data-result-row=""
                        tabIndex={0}
                        aria-label={`Open ${DIMENSIONS.model.title(primary.experiment)}`}
                        className={clickableTableItemClassName}
                        onClick={() => selectExperiment(primary.experiment)}
                        onKeyDown={(event) =>
                          activateOnKeyDown(event, () =>
                            selectExperiment(primary.experiment)
                          )
                        }
                      >
                        <th
                          scope="row"
                          className="border-r border-b border-border px-3 py-2.5 text-left font-medium text-foreground"
                        >
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span className="truncate">
                              <ExperimentLabel
                                experiment={primary.experiment}
                              />
                            </span>
                            <ExperimentRationaleTooltip
                              experiment={primary.experiment}
                            />
                          </span>
                        </th>
                        {metrics.map((metric) => (
                          <td
                            key={metric.id}
                            className="border-b border-border p-0 text-right"
                          >
                            {metric.id === "score" && summary ? (
                              <button
                                type="button"
                                aria-label={`Open ${DIMENSIONS.model.title(summary.experiment)}`}
                                className="block w-full cursor-pointer px-3 py-2.5 text-right outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                                onClick={(event) => {
                                  event.stopPropagation()
                                  selectExperiment(summary.experiment)
                                }}
                                onKeyDown={(event) => event.stopPropagation()}
                              >
                                <MetricValue
                                  metric={metric.id}
                                  summary={summary}
                                />
                              </button>
                            ) : (
                              <div className="px-3 py-2.5">
                                <MetricValue
                                  metric={metric.id}
                                  summary={summary}
                                />
                              </div>
                            )}
                          </td>
                        ))}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            ) : (
              <div className="grid min-h-72 place-items-center px-6 text-center text-sm text-muted-foreground">
                No results yet.
              </div>
            )}
          </div>
        </TabsContent>
      </Tabs>
      {selection ? (
        <SelectionSheet selection={selection} sourceResults={sourceResults} />
      ) : null}
    </Sheet>
  )
}
