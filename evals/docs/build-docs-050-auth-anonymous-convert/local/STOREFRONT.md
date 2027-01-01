# Storefront

Sprout's storefront is a browser app. It creates one `supabase` client with the project's publishable key and keeps
it for the whole visit. Sprout has no server of its own: the browser talks to Supabase directly, and the secret key
never ships to the browser. Someone who lands without being signed in is signed in by `startVisit` in
`src/visitor.js`, and fills a cart.

Both screens below call `src/account.js`, which does not exist yet. Each function throws if its step failed, and each
gets the client the person has been shopping with.

## Saving a cart to a new account

The "Save your cart" screen has two steps.

```js
import { createAccount, choosePassword } from './account.js'

// Step 1: the visitor types their email and presses "Save my cart".
await createAccount(supabase, email)
// The screen now says "Check your inbox".

// Step 2: the visitor opens the email, comes back to the storefront,
// and picks a password.
await choosePassword(supabase, password)
```

From then on the customer signs in with that email and password on any device, through
`supabase.auth.signInWithPassword`, and sees their cart.

## Signing in to an account they already have

Customers who already have an account sign in on the sign-in screen.

```js
import { signIn } from './account.js'

await signIn(supabase, email, password)
// The screen now shows the customer's cart.
```

After `signIn` resolves, the same client is signed in as the customer.
