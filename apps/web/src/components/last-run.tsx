import { useState } from "react"
import { ClockIcon } from "lucide-react"

import { ExperimentLabel } from "@/components/results/experiment-label"
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card"
import { getExperimentUploadDates, getLastRunDate } from "@/lib/eval-results"

const dateFormatter = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "short",
  day: "numeric",
  timeZone: "UTC",
})

function formatUploadDate(value: string) {
  return dateFormatter.format(new Date(value))
}

/**
 * The newest experiment upload date, with every experiment's upload date
 * behind a hover card.
 */
export function LastRun() {
  // Touch has no hover, so a tap toggles the card while the mouse keeps
  // Radix's own hover and focus behaviour.
  const [open, setOpen] = useState(false)
  const lastRun = getLastRunDate()
  const uploads = getExperimentUploadDates()

  if (!lastRun) {
    return null
  }

  return (
    <HoverCard open={open} onOpenChange={setOpen}>
      <HoverCardTrigger asChild>
        <button
          type="button"
          className="group/last-run flex w-fit cursor-default items-center gap-1.5 rounded-sm font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onPointerDown={(event) => {
            if (event.pointerType !== "mouse") setOpen((value) => !value)
          }}
        >
          <ClockIcon className="size-3.5 shrink-0 text-muted-foreground/60" />
          <span className="text-muted-foreground">Last run</span>
          <time
            dateTime={lastRun}
            className="text-foreground underline decoration-border decoration-dotted underline-offset-4 transition-colors group-hover/last-run:decoration-foreground group-focus-visible/last-run:decoration-foreground"
          >
            {formatUploadDate(lastRun)}
          </time>
        </button>
      </HoverCardTrigger>
      <HoverCardContent className="w-80">
        <h3 className="text-xs font-medium text-foreground">
          Experiment upload dates
        </h3>
        <table className="mt-3 w-full text-left text-xs text-muted-foreground">
          <caption className="sr-only">Experiment upload dates</caption>
          <tbody>
            {uploads.map(({ experiment, createdAt }) => (
              <tr key={experiment}>
                <th scope="row" className="py-1 pr-4 font-normal">
                  <ExperimentLabel experiment={experiment} compact />
                </th>
                <td className="py-1 text-right align-top whitespace-nowrap tabular-nums">
                  <time dateTime={createdAt}>{createdAt.slice(0, 10)}</time>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </HoverCardContent>
    </HoverCard>
  )
}
