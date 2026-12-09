import { useEffect, useRef, useState } from "react"

import { startGlyphLines } from "@/lib/glyph-lines/start-glyph-lines"

/**
 * The glyph-line grid the knowledge base draws behind its topic heroes
 * (supabase monorepo, apps/kb `HeroGrid`), on the engine copied into
 * `@/lib/glyph-lines`: a canvas paints 2.2px monospace glyphs along the lines
 * of the SVG beside it, which draw themselves in and carry the occasional
 * pulse.
 *
 * The cell metrics are the knowledge base's own (apps/kb src/lib/ascii/field.ts:
 * CELL_WIDTH 120, CELL_HEIGHT 26, four cells to a row). The lines are laid out
 * in CSS pixels against the measured host rather than in a fixed viewBox,
 * because this hero spans the page instead of flanking centred copy.
 */

const CELL_WIDTH = 120
const ROW_HEIGHT = 26 * 4

/** Each line runs this far from its middle, so it passes any border it can meet. */
const REACH = 2400

/** Clears the glyphs away from the copy, as the KB hero's radial backdrop does. */
const MASK =
  "radial-gradient(120% 120% at 78% 8%, black 0%, black 42%, transparent 88%)"

export function HeroBackdrop({ text }: { text: string }) {
  const hostRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const linesRef = useRef<SVGSVGElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      setSize((current) =>
        current.width === width && current.height === height
          ? current
          : { width, height }
      )
    })
    observer.observe(host)

    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !size.width) return

    return startGlyphLines({ canvas, linesRef, text })
  }, [text, size.width])

  // Columns step out from the middle, as the KB's do, so the rhythm lands the
  // same way on both sites. There is no middle column.
  const middleX = size.width / 2
  const columnSteps = Math.ceil(middleX / CELL_WIDTH)
  const rowSteps = Math.ceil(size.height / ROW_HEIGHT)

  // Nothing to lay out until the host is measured, which keeps the server's
  // markup free of degenerate lines.
  const lines = !size.width
    ? []
    : [
        ...Array.from({ length: columnSteps }, (_, step) => step + 1).flatMap(
          (step) =>
            [1, -1].map((side) => ({
              x: middleX + side * step * CELL_WIDTH,
              y: size.height / 2,
              dx: 0,
              dy: 1,
            }))
        ),
        ...Array.from({ length: rowSteps + 1 }, (_, step) => ({
          x: middleX,
          y: step * ROW_HEIGHT,
          dx: 1,
          dy: 0,
        })),
      ]

  return (
    <div
      ref={hostRef}
      aria-hidden
      className="pointer-events-none absolute inset-0 overflow-hidden"
      style={{ WebkitMaskImage: MASK, maskImage: MASK }}
    >
      <canvas
        ref={canvasRef}
        aria-hidden
        className="pointer-events-none absolute inset-0 size-full font-mono text-border-stronger caret-background [--glyph-lines-pulse:var(--color-primary)]"
      />
      <svg
        ref={linesRef}
        width={size.width}
        height={size.height}
        className="group/grid block size-full overflow-visible fill-none"
      >
        {lines.flatMap(({ x, y, dx, dy }, index) =>
          [1, -1].map((side) => (
            <line
              key={`${x}:${y}:${side}`}
              x1={x}
              y1={y}
              x2={x + dx * side * REACH}
              y2={y + dy * side * REACH}
              pathLength={1}
              data-glyph-line
              style={{ animationDelay: `${index * 22}ms` }}
              className="[stroke-dasharray:1] motion-safe:group-data-glyph-lines-ready/grid:animate-draw-line"
            />
          ))
        )}
      </svg>
    </div>
  )
}
