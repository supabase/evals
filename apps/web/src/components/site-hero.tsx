import { HeroBackdrop } from "@/components/hero-backdrop"
import { PageContainer } from "@/components/page-container"

/** The KB feeds its hero copy through the glyph lines; this hero does the same. */
const BACKDROP_TEXT = "SUPABASE EVALS + EVALUATING AGENTS ACROSS SUPABASE + "

export function SiteHero() {
  return (
    <header className="relative isolate overflow-hidden">
      <HeroBackdrop text={BACKDROP_TEXT} />
      <PageContainer className="relative pt-12 pb-6 md:pt-40! md:pb-8">
        <div className="flex max-w-xl flex-col gap-4">
          <h1 className="font-heading text-3xl font-medium tracking-normal text-foreground sm:text-5xl sm:leading-none">
            Supabase Evals
          </h1>
          <p className="text-sm text-muted-foreground lg:text-base">
            We evaluate model experiments across the Supabase developer journey,
            from building and deploying to investigating and resolving
            production issues, with real project context.
          </p>
        </div>
      </PageContainer>
    </header>
  )
}
