// Tidepool's API. Every route answers through this handler. Every answer
// carries an x-request-id header, which the web app's own code logs next to
// its errors.
export default {
  fetch: async (request) =>
    Response.json(
      { ok: true },
      { headers: { 'x-request-id': crypto.randomUUID() } }
    ),
};
