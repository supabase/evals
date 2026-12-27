# Signing out of Tidepool

People keep Tidepool open on their phone and their laptop at the same time, and plenty of them have a tablet on the
kitchen counter too. Every device signs in on its own and stays signed in until the person ends it.

Two buttons end a sign-in:

- **Sign out**, in the account menu. It ends the sign-in on the device it is pressed on, and only that one. Signing out
  of the laptop must not log anyone out of their phone or their tablet.
- **Sign out everywhere**, in Security settings. It is for when someone loses a phone. It ends every sign-in the person
  has, including the one on the device it is pressed on, so each of their devices has to sign in with the password
  again.

Neither button ever touches someone else's sign-ins.

The buttons are wired up in `src/menu.js`. Their code goes in `src/session.js`, one function each. Both get `supabase`,
the app's client for the device the button was pressed on, which is already signed in.
