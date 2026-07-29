// Live routes: GET /api/events (Server-Sent Events) and GET /api/changes
// (fallback poll). A builder for platform.routes; both routes run after the
// session middleware, which also checks the expected user (the
// `expectedUserId` query parameter on GET /api/events).
// The handlers belong to the live hub (server/live/sse.js), read from
// `services.live` when a request arrives.
// @spec DATA-LIVE-001, DATA-LIVE-020, DATA-LIVE-038

/**
 * @param {import('express').Router} router
 * @param {{ live: ReturnType<typeof import('../live/sse.js').createLiveHub> }} services
 */
export function routes(router, services) {
  router.get('/api/events', (req, res, next) => services.live.eventsHandler(req, res, next));
  router.get('/api/changes', (req, res, next) => services.live.changesHandler(req, res, next));
  return router;
}

export default routes;
