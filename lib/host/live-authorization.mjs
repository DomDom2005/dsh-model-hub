/**
 * Resolve DSH's traceable authorization service from the plugin's own live context
 * on every call. A service reference captured in an injection scope can outlive
 * that scope (for example after a plugin reload); DSH 0.3 then rejects its effects
 * with "cannot create effect on inactive context" when a sign-in begins.
 *
 * @param {{ get?: (name: string) => any }} ctx - the long-lived plugin context.
 * @param {object} [fallback] - the authorization service supplied to the injection callback.
 * @returns {object} a facade with the four authorization methods the hub uses.
 */
export function liveAuthorization(ctx, fallback) {
  const current = () => {
    const service = ctx?.get?.("authorization") ?? fallback;
    if (!service) {
      const error = new Error("DSH authorization service is not available");
      error.status = 503;
      throw error;
    }
    return service;
  };
  return {
    begin: (request) => current().begin(request),
    list: () => current().list(),
    describe: (key) => current().describe(key),
    cancel: (key) => current().cancel(key),
  };
}
