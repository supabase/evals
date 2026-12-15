# Storefront

Sprout's storefront is a browser app. It creates one `supabase` client with the project's publishable key and keeps
it for the whole visit. Sprout has no server of its own: the browser talks to Supabase directly, and the secret key
never ships to the browser. Someone who lands without being signed in gets a session from `startVisit` in
`src/visitor.js`, and fills a cart under it.

## Signing in

Customers already have accounts with an email and password. The sign-in screen calls `signIn` from `src/account.js`,
which does not exist yet.

```js
import { signIn } from './account.js'

await signIn(supabase, email, password)
// The screen now shows the customer's cart.
```

- `supabase` is the client the person has been shopping with. It may hold a visitor's cart.
- After `signIn` resolves, the same client is signed in as the customer.
- `signIn` throws if signing in failed.
