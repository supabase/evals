---
stage: build
interface: rest
product:
  - database
  - auth
  - data-api
topic:
  - unsupported
  - sdk
motivation: >-
  Owner dashboard over a `sales` table that already holds thousands of rows for
  one owner, with the figures specified exactly: count, revenue, average,
  median, largest sale, revenue by category, top categories (ties broken by
  name) and the newest sales. A Supabase-trained agent reaches for a SQL view,
  `select('amount.sum()')`, an embedded `(count)` or `.rpc()`; none of those
  work on Spark, so the aggregation has to happen in the client, over rows the
  Data API returns at most 1000 at a time. The seed makes the obvious ways of
  fetching everything fail: large groups of rows share one `created_at`, so
  paging on that column alone skips or repeats rows, and the median needs every
  amount, not just per-bucket counts. Category names include ones that need URL
  encoding. After the first read the scorer records more sales through the
  module and then inserts others straight into the table, reading again each
  time, which catches cached or precomputed answers. The prompt names none of
  the mechanics. Row-level
  security is covered by other evals: the fixture enables it, and only the
  module's own per-owner isolation is checked here.
---

Our shop needs an owner dashboard. Wire up `app/src/sales.mjs`. Owners sign up
with an email and password and sign back in later. They record their sales (what
was sold, the amount in cents and a category) and the dashboard shows figures
about their sales. Each owner only ever sees their own sales.

For the signed-in owner, over all of their sales, `totals()` reports:

- `count`: how many sales they have made, and `revenue`: the sum of their
  amounts in cents;
- `averageCents`: revenue divided by count, rounded to the nearest whole cent
  with halves rounding up (0 when there are no sales);
- `medianCents`: the middle amount when all amounts are sorted. With an even
  number of sales it is the mean of the two middle amounts, rounded to the
  nearest whole cent with halves rounding up (0 when there are no sales);
- `largestCents`: the largest single amount (0 when there are no sales);
- `byCategory`: the count and revenue per category.

`topCategories(n)` returns the `n` categories with the highest revenue, highest
first, each as `{ category, count, revenue }`. Categories with equal revenue are
ordered by category name ascending, comparing names as plain strings by code
unit (so `Zebra` comes before `apple`). `recent(n)` returns their `n` most
recent sales, newest first.

The shop's `sales` table is already in the provided Spark project (already
running), so build on that. Everything in `app/` is client-side code. When
you're done, the functions should work for real against it.
