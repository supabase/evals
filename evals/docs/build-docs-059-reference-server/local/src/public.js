// Tidepool's public API. Every route answers through this handler.
export default {
  fetch: async (request) => Response.json({ ok: true, person: null }),
};
