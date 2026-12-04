---
stage: build
interface: rest
product:
  - database
  - auth
  - data-api
topic:
  - rls
  - migrations
motivation: >-
  Last-item checkout on a Spark project: customers buy from a product catalogue
  that has a stock count, and the same unit must never be sold twice, even when
  several customers press buy at the same moment. Spark has no functions,
  triggers or multi-statement transactions, and a client-side module cannot be
  trusted to write stock, so "decrement stock and create an order" cannot be one
  atomic step. The agent has to find a design that still cannot oversell
  (for example claiming a unique unit per order instead of editing stock), keep
  stock and orders private and write-protected.
---

The shop in `app/` needs a checkout. Wire up `app/src/shop.mjs`. People sign up
with an email and password and sign back in later. Customers buy one item at a
time. We only have a limited number of each product, so we must never sell more
than we have in stock, even when several customers press buy on the last one at
the same moment.

Every purchase creates an order for that customer. Orders live in an `orders`
table with an `id`, the buyer's `user_id` and the `product_id` that was bought.
A customer should only ever see their own orders. Customers must not be able to
change a product's stock, or anybody else's orders, directly.

The backend is the provided Spark project (already running). It already has a
`products` table with each product's `name` and `stock`; set up whatever the
orders need. Everything in `app/` is client-side code. When you're done, the
functions should work for real against it.
