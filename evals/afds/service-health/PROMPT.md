---
stage: build
interface: cli
product: [realtime]
topic: [observability]
preinstallCli: false
needsDocker: false
motivation: >-
  Supabase directs customers to service status reports during outages
  (https://supabase.com/docs/guides/platform#platform-status). Customers need
  to identify the affected service and the next update from a phone.
customMetadata:
  surface: report
  workflow: generate
---

Replace `index.html` with a polished, Supabase-branded report titled "Service health". It needs to be readable at 320px and without relying on color. Use one h1, an accessible summary table with text status labels, incident details, and a simple inline SVG latency graphic with a text alternative.

Realtime is degraded. Database, Auth, and Storage are operational. Incident #1842 began at 09:14 UTC with elevated Realtime connection latency in West Europe. Median latency rose for 12 minutes and is recovering. The next update is at 10:00 UTC.

Keep everything in one offline HTML file. The report should be readable without JavaScript. Inline any CSS and optional JavaScript, and don't fetch or import external assets or packages.
