import { useState } from "react"
import { ChevronDownIcon } from "lucide-react"
import { changelog } from "@/data/changelog"

const dateLabel = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
})

const recentCount = 3

export function BenchmarkUpdates() {
  const [expanded, setExpanded] = useState(false)
  const updates = expanded ? changelog : changelog.slice(0, recentCount)

  return (
    <section aria-labelledby="updates-title" className="mt-10">
      <h2 id="updates-title" className="text-base font-medium text-foreground">
        Benchmark updates
      </h2>
      <ol
        id="benchmark-updates"
        className="mt-3 divide-y divide-border border-y border-border"
      >
        {updates.map(({ date, summary }) => (
          <li
            key={date}
            className="grid gap-1 py-4 text-[13px] leading-6 sm:grid-cols-[8rem_1fr] sm:gap-4"
          >
            <time
              dateTime={date}
              className="text-muted-foreground tabular-nums"
            >
              {dateLabel.format(new Date(date))}
            </time>
            <p>{summary}</p>
          </li>
        ))}
      </ol>
      {changelog.length > recentCount && (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls="benchmark-updates"
          onClick={() => setExpanded(!expanded)}
          className="mt-3 inline-flex cursor-pointer items-center gap-1.5 rounded-md py-1.5 text-[13px] font-medium text-muted-foreground hover:text-foreground"
        >
          {expanded ? "Show fewer updates" : "Show all updates"}
          <ChevronDownIcon
            aria-hidden
            className={expanded ? "size-4 rotate-180" : "size-4"}
          />
        </button>
      )}
    </section>
  )
}
