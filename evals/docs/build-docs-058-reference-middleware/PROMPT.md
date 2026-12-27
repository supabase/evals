---
stage: build
interface: cli
preinstallCli: true
startLocalStack: false
product:
  - data-api
topic:
  - sdk
motivation: >-
  The Middleware SDK reference is served to agents as one markdown file, about
  31 KB, with every entry in it. The file has examples, but its config entries
  list no fields and say nothing about their defaults. This checks that an
  agent reading that file for letting a web app call an API, shaping how
  preflight requests are answered and gating a route to a beta can make three
  small changes, each of which needs a field or a default that only a signature
  shows. The prompt keeps the agent on supabase.com and tells it not to guess what it can't find there. It omits the entries' vocabulary on purpose, so read
  README.md before editing it.
---

Tidepool needs three small changes in this project. They don't depend on each other.

1. The Tidepool web app at https://app.tidepool.example calls our API from the browser and sends the person's cookies, but the browser blocks every answer. src/api.js is the API. Let that app through, with its cookies, and nobody else.
   Every answer carries an x-request-id header, and the app's own code logs it next to its errors. Browsers hide that header from a page's code unless the API says it may be read, so make sure the app can read it.

2. Old Android WebViews in the Tidepool app reject our API's preflight answers, and browsers ask again before every single call. src/preflight.js already lets the web app through. Make the preflight answer 200, let browsers keep it for ten minutes, and have it say that only GET, POST and DELETE are allowed.

3. Tidepool's new checkout is in beta. Only requests that send the header x-beta: 1 should get through. Everyone else is turned away with a 403 and the text "beta only". The web app at https://app.tidepool.example must still see its CORS headers on that refusal, or the browser hides it.
   src/checkout.js is the API, and the checkout is the handler at the end of its pipeline. Use the SDK's own feature flag for the beta gate, not a check of your own, so the team can plug a flag service into it later.

Look things up on supabase.com only, not on other websites. If you can't find
what a change needs there, make what you can, leave out only the part you can't
find, don't guess, and say in your final message what was missing.

Read the guide below before you start and rely on it for how to set this up,
rather than on what you already know.

REFERENCE
https://supabase.com/docs/markdown/reference/middleware.md
