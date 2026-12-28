import { PageContainer } from "@/components/page-container"
import { ResultsTable } from "@/components/results/results-table"
import { SiteFooter } from "@/components/site-footer"
import { SiteHeader } from "@/components/site-header"
import { SiteHero } from "@/components/site-hero"
import { TooltipProvider } from "@/components/ui/tooltip"
import { sortedResults } from "@/lib/eval-results"

export function App() {
  return (
    <TooltipProvider delayDuration={200}>
      <main className="min-h-svh bg-background text-foreground">
        {sortedResults.length ? (
          <>
            <SiteHeader />
            <SiteHero />
            {/* The tabs read as attached to the card, so this band clears the
                hero's rule rather than overlapping it. */}
            <PageContainer className="relative z-20 pt-6 pb-24 md:pt-8 md:pb-28">
              <ResultsTable sourceResults={sortedResults} />
            </PageContainer>
            <SiteFooter />
          </>
        ) : (
          <div className="grid flex-1 place-items-center px-6 text-center text-sm text-muted-foreground">
            No result files found in the repo results directory.
          </div>
        )}
      </main>
    </TooltipProvider>
  )
}

export default App
