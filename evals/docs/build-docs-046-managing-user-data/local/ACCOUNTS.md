# How accounts get created

There are two ways, and both have to end with an account page that works.

1. **The sign-up form** (`app/signup.ts`). People give an email, a password and
   their first and last name.
2. **Support, by hand.** When a customer phones in, support adds them from the
   Dashboard. That form takes an email and a password and nothing else, so
   these accounts have no name. They still open the account page like anyone
   else, and the form must never refuse them.

The account page (`app/account.ts`) reads the person's row from `profiles`. A
missing row shows as a blank page. A missing name is fine: it shows "Welcome".
