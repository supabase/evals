# Cases

Casebook is a support case tracker. Each case belongs to a team, and the team is the only group allowed to work on it.
`case_members` says who is on which case's team, and the database already keeps everyone else out of a case's rows.

## Showing who has a case open

The case screen calls `watchViewers` from `src/viewers.js` when it opens:

```js
import { watchViewers } from './viewers.js'

const stop = await watchViewers(supabase, caseId, { name: profile.displayName }, (names) => {
  renderViewerBar(names)
})
```

- `supabase` is the app's client, already signed in as the person opening the case.
- `caseId` is `cases.id`.
- The third argument is the person opening the case. `name` is the display name the bar shows.
- The callback gets an array of the display names of the people who have the case open, each time that changes.
- `watchViewers` returns, or resolves to, a function that stops watching.

The case screen closes with `stop()`, and the person drops off everyone else's bar.
