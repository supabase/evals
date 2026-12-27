import { withCors } from '@supabase/middleware/cors';

// Tidepool's API. Every route answers through this handler. The web app at
// https://app.tidepool.example is already let through, with its cookies.
export default {
  fetch: withCors(
    { origin: ['https://app.tidepool.example'], credentials: true },
    async () => Response.json({ ok: true })
  ),
};
