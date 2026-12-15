/**
 * Omega API Proxy Worker, for a brand whose api domain fronts its own backend
 * instead of Firebase Hosting: /omega goes to the brand's Firebase Functions, and
 * everything else passes through to the origin untouched. FUNCTIONS_REGION is the
 * binding the edge service puts on every worker.
 *
 * Attach via edge.providers.cloudflare.workers config, e.g.:
 *   { script: 'omega-api-proxy.js', route: 'api.{ domain }/omega*',
 *     env: { FIREBASE_PROJECT_ID: '…' } }
 */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Get Firebase project ID from environment variable
    const firebaseProjectId = env.FIREBASE_PROJECT_ID;

    // Check if path starts with /omega
    if (url.pathname.startsWith('/omega')) {
      // Build Firebase URL, removing the prefix
      const firebasePath = url.pathname.replace('/omega', '') || '/';
      const firebaseUrl = `https://${env.FUNCTIONS_REGION}-${firebaseProjectId}.cloudfunctions.net/omega_api${firebasePath}${url.search}`;

      // Proxy the request
      return fetch(firebaseUrl, {
        method: request.method,
        headers: request.headers,
        body: request.body,
      });
    }

    // Pass everything else through
    return fetch(request);
  }
};
