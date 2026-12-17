---
stage: build
interface: cli
product: [database]
topic: [tests]
preinstallCli: false
needsDocker: false
motivation: >-
  A Table Editor prototype opened with some CSV fields selected and
  reopened with none after cancellation. Studio has distinct export paths for
  matching rows and a row selection.
  https://github.com/supabase/supabase/blob/master/apps/studio/components/grid/components/header/Header.tsx
customMetadata:
  surface: studio
  workflow: generate
---

I want users in the Supabase Table Editor to be able to export specific columns from a filtered table as CSV without changing their current table view. Help me design this feature.

Make it interactive in the supplied `index.html`. Use both export actions and show a CSV preview in the page. Keep it in one offline file with no downloads or external dependencies.
