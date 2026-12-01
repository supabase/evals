import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { passRateClassName } from "@/components/results/table-shared"
import { cn } from "@/lib/utils"

const SIZE = 48
const STROKE = 3
const RADIUS = (SIZE - STROKE) / 2
const CIRCUMFERENCE = 2 * Math.PI * RADIUS

/**
 * The pass rate as a ring. The fill carries severity on the same thresholds as
 * the rest of the results, and the unfilled track is the same hue at low alpha
 * so the state reads around the whole ring. The figure in the middle stays in
 * ink rather than the severity colour, so the number is never colour-alone.
 */
export function ScoreDonut({
  passed,
  total,
  taskCount,
}: {
  passed: number
  total: number
  taskCount: number
}) {
  if (!total) {
    return null
  }

  const passRate = Math.round((passed / total) * 100)
  const runLabel = `${passed} of ${total} ${total === 1 ? "run" : "runs"} passed`
  const taskLabel = `${taskCount} ${taskCount === 1 ? "task" : "tasks"}`

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="img"
          aria-label={`${passRate}% pass rate, ${runLabel}, ${taskLabel}`}
          // Deliberately not focusable: the sheet puts focus on its first
          // focusable child as it opens, which popped this tooltip every time.
          // The label above carries the same figures.
          className={cn(
            "relative inline-grid shrink-0 cursor-default place-items-center rounded-full",
            passRateClassName(passRate)
          )}
          style={{ width: SIZE, height: SIZE }}
        >
          <svg
            width={SIZE}
            height={SIZE}
            viewBox={`0 0 ${SIZE} ${SIZE}`}
            className="-rotate-90"
            aria-hidden
          >
            <circle
              cx={SIZE / 2}
              cy={SIZE / 2}
              r={RADIUS}
              fill="none"
              stroke="currentColor"
              strokeOpacity={0.18}
              strokeWidth={STROKE}
            />
            <circle
              cx={SIZE / 2}
              cy={SIZE / 2}
              r={RADIUS}
              fill="none"
              stroke="currentColor"
              strokeWidth={STROKE}
              strokeLinecap="round"
              strokeDasharray={CIRCUMFERENCE}
              strokeDashoffset={CIRCUMFERENCE * (1 - passed / total)}
            />
          </svg>
          <span className="absolute font-mono text-xs font-medium text-foreground tabular-nums">
            {passRate}%
          </span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" align="start">
        <span className="block">{runLabel}</span>
        <span className="block text-popover-foreground/70">
          across {taskLabel}
        </span>
      </TooltipContent>
    </Tooltip>
  )
}
