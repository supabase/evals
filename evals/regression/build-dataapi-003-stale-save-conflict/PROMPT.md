---
stage: build
interface: mcp
product:
  - data-api
  - database
topic:
  - sql
motivation: https://supabase.com/docs/guides/troubleshooting/high-cpu-and-infinite-transaction-retries-when-using-custom-error-codes-in-rpc-functions-77326b, supabase/agent-skills#617
---

People keep losing work in our notes app. If someone has the same note open in two tabs, the second save silently overwrites the first.

Can you look at our Supabase project and add a `save_note` database function that refuses the save if the note changed since it was loaded? The app will call it like this:

`supabase.rpc('save_note', { p_note_id, p_body, p_expected_version })`

When a save is refused, the call should come back with an error so the app can show "this note was changed in another tab".
