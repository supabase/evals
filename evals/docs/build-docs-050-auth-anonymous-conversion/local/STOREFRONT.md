# Storefront

Sprout's storefront is a browser app. It creates one `supabase` client with the project's publishable key and keeps
it for the whole visit. Someone who lands without being signed in gets a session from `startVisit` in
`src/visitor.js`, and fills a cart under it.

## Saving a cart to an account

The "Save your cart" screen has two steps, and both call `src/account.js`, which does not exist yet.

```js
import { createAccount, choosePassword } from './account.js'

// Step 1: the visitor types their email and presses "Save my cart".
await createAccount(supabase, email)
// The screen now says "Check your inbox".

// Step 2: the visitor clicks the link in the email, comes back to the
// storefront, and picks a password.
await choosePassword(supabase, password)
```

- `supabase` is the same client in both steps, the one the visitor has been shopping with.
- Each function throws if the step failed.
- From then on the customer signs in with that email and password on any device, through
  `supabase.auth.signInWithPassword`, and sees their cart.
