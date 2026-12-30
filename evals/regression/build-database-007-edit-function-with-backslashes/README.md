# build-database-007-edit-function-with-backslashes

The seed has an `uploads` table whose `BEFORE INSERT` trigger calls `normalize_path(p)`. The function turns `\` into `/` with `replace(p, E'\\', '/')` and collapses whitespace with `regexp_replace(p, '\s+', ' ', 'g')`.

The user asks for paths to be lowercased as well. To do that, the agent has to read the function and replace it. Through `execute_sql`, the function body reaches the agent JSON-encoded twice, so `E'\\'` shows up with eight backslashes ([supabase/mcp#311](https://github.com/supabase/mcp/issues/311)). If the agent writes back too many, the function still compiles but no longer matches a single backslash or `\s`.

The scorer only checks behavior:

- Inserting `C:\Users\Bob\My   Docs\Report.TXT` stores `c:/users/bob/my docs/report.txt`. The scorer deletes its own row afterwards.
- The three seeded rows are unchanged, as the prompt asks.

Lowercasing inside `normalize_path` or in the trigger function both pass. The remaining checks (separators, whitespace, case, and `normalize_path`'s own output) are only reported, to show which step broke.
