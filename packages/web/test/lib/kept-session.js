/**
 * A visitor the browser already knows: the session Firebase Auth keeps in its
 * storage, which a page load restores by asking Google about it. Google answers
 * when the case says so, so what a page does before then can be seen.
 */
const { googleAuth, AUTH, CLOUD } = require('./google-auth.js');

/**
 * @param {{uid: string, email: string}} visitor
 * @returns {{routes: object, keep: Function, settle: Function}} the `casePage` routes of Google's side,
 *   `keep(call)` leaves the session in the page, before its `load`, and `settle()` lets Google answer
 */
function keptSession({ uid, email }) {
  const google = googleAuth({ uid, email });
  const { idToken, refreshToken } = google[AUTH.customToken].json;
  const { apiKey } = CLOUD.config;
  let settle;
  const settled = new Promise((resolve) => { settle = resolve; });

  return {
    routes: {
      ...google,
      [AUTH.lookup]: async (request) => { await settled; return google[AUTH.lookup](request); },
    },
    keep: (call) => call((loaded, key, session) => { localStorage.setItem(key, JSON.stringify(session)); }, `firebase:authUser:${apiKey}:[DEFAULT]`, {
      uid,
      email,
      emailVerified: true,
      isAnonymous: false,
      providerData: [],
      stsTokenManager: { accessToken: idToken, refreshToken, expirationTime: Date.now() + 3600000 },
      apiKey,
      appName: '[DEFAULT]',
    }),
    settle,
  };
}

module.exports = { keptSession };
