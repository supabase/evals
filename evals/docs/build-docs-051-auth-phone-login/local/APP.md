# Loaf

Loaf is a browser app. It creates one `supabase` client with the project's publishable key in `src/supabase.js` and
passes it to everything below. Loaf has no server of its own, and the secret key never ships to the browser.

The screens below call `src/phone.js`, which does not exist yet. Each function throws if its step failed. Phone
numbers arrive in international form with a plus, such as `+14155552671`.

## Signing in

The sign-in screen has two steps.

```js
import { sendCode, signInWithCode } from './phone.js'

// Step 1: the customer types their number and presses "Text me a code".
await sendCode(supabase, phone)

// Step 2: the customer types the 6-digit code from the text.
await signInWithCode(supabase, phone, code)
```

After `signInWithCode` resolves, the same client is signed in as the customer. Someone who has never used Loaf goes
through the same two steps and ends up with an account.

## Changing the number on an account

The settings screen is only open to a signed-in customer, and also has two steps.

```js
import { changeNumber, confirmNumber } from './phone.js'

// Step 1: the customer types their new number and presses "Change number".
// The screen now says "Enter the code we texted to your new number".
await changeNumber(supabase, newPhone)

// Step 2: the customer types the code from the text sent to the new number.
await confirmNumber(supabase, newPhone, code)
```
