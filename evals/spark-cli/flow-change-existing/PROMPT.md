---
stage: build
interface: cli
preinstallCli: true
startLocalStack: false
needsDocker: true
product:
  - database
  - auth
topic:
  - migrations
---

Add due dates to tasks and list overdue ones

## The app contract

Build a small Node app in the `app/` folder of this project.

- Run it with `npm start` from `app/`. It listens on the port in `$PORT`.
- It reads `SUPABASE_URL` and `SUPABASE_ANON_KEY` from its environment. Do not write either value into a file. The test runner sets both from the local Supabase stack when it starts your app.
- Make sure it works on the local stack: when you finish, the project's local Supabase stack is running with your schema applied.
- The data lives in the project's local Supabase database, in the table `public.tasks`:

  | column | type |
  |---|---|
  | `id` | `uuid`, primary key |
  | `user_id` | `uuid` |
  | `title` | `text` |
  | `done` | `boolean` |
  | `due_date` | `date`, may be null |
  | `updated_at` | `timestamptz` |

  Only add the columns the task needs. Put the schema in a migration under `supabase/migrations/`, so that replaying the migrations from scratch rebuilds it.

All routes speak JSON.

| Route | Body or query | Returns |
|---|---|---|
| `POST /signup` | `{email, password}` | `{access_token}` |
| `POST /login` | `{email, password}` | `{access_token}` |
| `GET /tasks` | optional `?done=true` or `?done=false`, optional `?overdue=true` | `[{id, title, done, due_date}]` |
| `POST /tasks` | `{title, due_date?}` | the new task |
| `PATCH /tasks/:id` | any of `{title, done, due_date}` | the updated task |
| `DELETE /tasks/:id` | none | status 204, no body |

Every `/tasks` route takes the header `Authorization: Bearer <access_token>`. Use that same token for the app's calls to Supabase, so each request acts as the signed-in user.
