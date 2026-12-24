import { useState } from "react"
import { InfoIcon } from "lucide-react"

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { getExperimentRationale } from "@/lib/eval-results"

/** Why an experiment is on the board, next to its name in the results table. */
export function ExperimentRationaleTooltip({
  experiment,
}: {
  experiment: string
}) {
  // Touch has no hover, so a tap toggles the tooltip while the mouse keeps
  // Radix's own hover and focus behaviour.
  const [open, setOpen] = useState(false)
  const rationale = getExperimentRationale(experiment)

  if (!rationale) {
    return null
  }

  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label="Why this experiment"
          className="shrink-0 cursor-help rounded-sm text-muted-foreground/60 transition-colors outline-none hover:text-foreground focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          onClick={(event) => event.stopPropagation()}
          onPointerDown={(event) => {
            event.stopPropagation()
            if (event.pointerType !== "mouse") setOpen((value) => !value)
          }}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <InfoIcon className="size-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" align="start" className="max-w-xs">
        {rationale.summary.map((part, index) =>
          typeof part === "string" ? (
            part
          ) : (
            <a
              key={index}
              href={part.url}
              target="_blank"
              rel="noreferrer"
              className="underline decoration-popover-foreground/40 underline-offset-2 hover:decoration-popover-foreground"
            >
              {part.text}
            </a>
          )
        )}
      </TooltipContent>
    </Tooltip>
  )
}
