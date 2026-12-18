import { pipeline } from '@supabase/middleware';
import { withCors } from '@supabase/middleware/cors';

// Tidepool's API. Every route answers through this handler. The web app at
// https://app.tidepool.example is already let through. The checkout is the
// handler at the end of the pipeline.
export default {
  fetch: pipeline(
    [withCors({ origin: ['https://app.tidepool.example'] })],
    async () => Response.json({ ok: true })
  ),
};
