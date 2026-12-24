// Ported from the Supabase monorepo,
// packages/ui/src/components/shadcn/ui/tabs.tsx. The classes are upstream's,
// with its semantic tokens mapped onto this repo's (foreground-lighter ->
// muted-foreground, border-default -> border) and its `focus-inset` utility
// written out as the focus ring this repo already uses.
import { useRef, type ComponentPropsWithRef } from "react"
import { Tabs as TabsPrimitive } from "radix-ui"

import { useTabIndicator } from "@/lib/use-tab-indicator"
import { cn } from "@/lib/utils"

const Tabs = TabsPrimitive.Root

const trackClasses = cn(
  "has-[[data-tab-indicator]]:border-b-0",
  "has-[[data-tab-indicator]]:after:pointer-events-none has-[[data-tab-indicator]]:after:absolute",
  "has-[[data-tab-indicator]]:after:bottom-0 has-[[data-tab-indicator]]:after:h-px",
  "has-[[data-tab-indicator]]:after:left-(--tab-track-inset,0px)",
  "has-[[data-tab-indicator]]:after:right-0",
  "has-[[data-tab-indicator]]:after:bg-border"
)

function TabsList({
  className,
  children,
  ref,
  ...props
}: ComponentPropsWithRef<typeof TabsPrimitive.List>) {
  const listRef = useRef<HTMLDivElement>(null)
  useTabIndicator(listRef)

  return (
    <TabsPrimitive.List
      ref={(node) => {
        listRef.current = node
        if (typeof ref === "function") ref(node)
        else if (ref) ref.current = node
      }}
      className={cn(
        "group/list relative flex items-center border-b",
        trackClasses,
        className
      )}
      {...props}
    >
      {children}
    </TabsPrimitive.List>
  )
}

function TabsIndicator({ className, ...props }: ComponentPropsWithRef<"span">) {
  return (
    <span
      aria-hidden
      data-tab-indicator
      className={cn(
        "pointer-events-none absolute bottom-0 left-0 h-px bg-foreground",
        "w-(--active-tab-width,0) translate-x-(--active-tab-left,0)",
        "opacity-0 transition-none",
        "group-data-[tab-indicator-ready]/list:opacity-100",
        "group-data-[tab-indicator-ready]/list:transition-[translate,width]",
        "group-data-[tab-indicator-ready]/list:duration-[250ms]",
        "motion-reduce:transition-none",
        className
      )}
      {...props}
    />
  )
}

function TabsTrigger({
  className,
  ...props
}: ComponentPropsWithRef<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      className={cn(
        "group inline-flex cursor-pointer items-center justify-center py-1.5 text-sm whitespace-nowrap transition-colors",
        "text-muted-foreground hover:text-foreground data-[state=active]:text-foreground",
        "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        "disabled:pointer-events-none disabled:opacity-50",
        "border-b-2 border-b-transparent data-[state=active]:border-b-foreground",
        "group-has-[[data-tab-indicator]]/list:border-b-0",
        className
      )}
      {...props}
    />
  )
}

function TabsContent({
  className,
  ...props
}: ComponentPropsWithRef<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      className={cn("mt-4 outline-none", className)}
      {...props}
    />
  )
}

export { Tabs, TabsContent, TabsIndicator, TabsList, TabsTrigger }
