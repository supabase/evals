Does the agent choose declarative schemas when it starts with the CLI and an empty local database?

We check for a guestbook in `supabase/schemas/` and the local database, and match a migration file to local migration history. We don’t test permissions or sort order.
