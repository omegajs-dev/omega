/**
 * Google's half of a sign-in, as `casePage` routes: what Firebase Auth's servers
 * and its hosted redirect handler answer the real SDK in the page, since the real
 * ones are a cloud. A case changes an answer by key:
 * `{ ...googleAuth({ uid }), [AUTH.delete]: { abort: true } }`.
 */

// The calls the SDK makes, each a route key, on the servers at `origin`.
const keysAt = (origin) => {
  const toolkit = `${origin}identitytoolkit.googleapis.com/v1`;
  return {
    customToken: `POST ${toolkit}/accounts:signInWithCustomToken`,
    password: `POST ${toolkit}/accounts:signInWithPassword`,
    idp: `POST ${toolkit}/accounts:signInWithIdp`,
    signUp: `POST ${toolkit}/accounts:signUp`,
    resetMail: `POST ${toolkit}/accounts:sendOobCode`,
    lookup: `POST ${toolkit}/accounts:lookup`,
    delete: `POST ${toolkit}/accounts:delete`,
    project: `GET ${toolkit}/projects`,
    refresh: `POST ${origin}securetoken.googleapis.com/v1/token`,
    // Where a redirect sign-in leaves the site for, on the brand's own host.
    handler: 'GET /__/auth/handler',
    bridge: 'GET https://apis.google.com/js/api.js',
  };
};

// Google's own servers, and the auth emulator's copy of them in development.
const AUTH = keysAt('https://');
const EMULATED_AUTH = keysAt('http://127.0.0.1:9099/');

// The dev port map of a page whose auth is the one above.
const DEV_PORTS = { auth: 9099, hosting: 5002, firestore: 8080 };

// The web SDK config of a brand whose auth domain is its own host.
const CLOUD = {
  config: {
    apiKey: 'test-key', authDomain: 'brand.test', projectId: 'brand-test', appId: '1:1:web:1', messagingSenderId: '1',
  },
};

// An unsigned token: the SDK reads its claims and never its signature. It is the
// refresh token too, so each later call says whose account it is.
const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const tokenOf = ({ uid, email }) => `${part({ alg: 'none' })}.${part({ sub: uid, email, iat: 0, exp: 4102444800 })}.x`;
const claimsOf = (token) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url'));

const session = (account) => ({ json: { idToken: tokenOf(account), refreshToken: tokenOf(account), expiresIn: '3600' } });

/**
 * @param {object} [account] - Who a custom token signs in; a password or a sign-up signs in whoever it names, its email the uid.
 * @param {string} [account.uid]
 * @param {string} [account.email]
 * @param {object} [keys] - `AUTH` or `EMULATED_AUTH`.
 * @returns {Object<string, object|Function>} The routes.
 */
function googleAuth({ uid = 'u1', email = 'a@brand.test' } = {}, keys = AUTH) {
  return {
    [keys.customToken]: session({ uid, email }),
    [keys.password]: ({ body }) => session({ uid: body.email, email: body.email }),
    [keys.signUp]: ({ body }) => session({ uid: body.email, email: body.email }),
    [keys.resetMail]: { json: {} },
    [keys.lookup]: ({ body }) => {
      const claims = claimsOf(body.idToken);
      return { json: { users: [{ localId: claims.sub, email: claims.email, emailVerified: true }] } };
    },
    [keys.refresh]: ({ body }) => {
      const token = new URLSearchParams(body).get('refresh_token');
      return { json: { access_token: token, refresh_token: token, expires_in: '3600', user_id: claimsOf(token).sub, project_id: CLOUD.config.projectId } };
    },
    [keys.delete]: { json: {} },
    [keys.project]: { json: { projectId: CLOUD.config.projectId, authorizedDomains: ['brand.test'] } },
    [keys.handler]: { abort: true },
  };
}

// How a trip to a provider ends, as the handler tells the SDK: the provider's
// response to trade for a session, or the code of the error it ended with.
const tripEnd = ({ type, eventId = null, refused = null }) => ({
  type, eventId, sessionId: 'session', tenantId: null, postBody: null,
  error: refused && { code: refused, message: refused },
  urlResponse: refused ? null : 'https://brand.test/__/auth/handler?code=abc',
});

// What the handler's frame tells a page whose tab is back from no trip.
const NO_TRIP = { ...tripEnd({ type: 'unknown', refused: 'auth/no-auth-event' }), sessionId: null };

// Where `handlerPage` leaves the end of a trip for the page the tab goes back to.
const TRIP_END = 'case:tripEnd';

// The script the SDK opens the handler's frame with. The frame tells the page how a trip
// ended: `returned`, else the end the tab brought back, and any a popup tells it later.
const bridgeScript = (returned = null) => `
  const frame = {
    restyle: async () => {},
    ping: async (answered) => answered([]),
    send: () => {},
    register: (name, heard) => {
      if (name !== 'authEvent') return;
      window.__tripEnded = (authEvent) => { heard({ authEvent }); };
      const brought = ${JSON.stringify(returned)} ?? JSON.parse(sessionStorage.getItem('${TRIP_END}'));
      sessionStorage.removeItem('${TRIP_END}');
      setTimeout(() => window.__tripEnded(brought ?? ${JSON.stringify(NO_TRIP)}));
    },
  };
  window.gapi = {
    load: (name, { callback }) => callback(),
    iframes: { getContext: () => ({ open: (options, opened) => opened(frame) }) },
  };
  window[new URL(document.currentScript.src).searchParams.get('onload')]();`;

// The handler, standing in for the provider's own pages too: a popup tells its
// opener, and a tab goes back to the page it left, by a page load of its own.
const handlerPage = ({ authType, eventId, redirectUrl }, refused) => (authType.endsWith('ViaPopup')
  ? `<script>opener.__tripEnded(${JSON.stringify(tripEnd({ type: authType, eventId, refused }))});</script>`
  : `<script>
    sessionStorage.setItem('${TRIP_END}', ${JSON.stringify(JSON.stringify(tripEnd({ type: authType, eventId, refused })))});
    location.replace(${JSON.stringify(redirectUrl)});
  </script>`);

/**
 * The routes of a tab back from a provider, which `signIn` answers: the SDK
 * trades the provider's response for a session there.
 * @param {object} signIn - The route's answer.
 * @returns {Object<string, object>}
 */
const returnFromProvider = (signIn) => ({
  [AUTH.bridge]: { body: bridgeScript(tripEnd({ type: 'signInViaRedirect' })) },
  [AUTH.idp]: signIn,
});

/**
 * The routes of the whole trip to Google and back, by redirect and by popup.
 * @param {object} [account] - Who picks their Google account.
 * @param {string} [account.email]
 * @param {boolean} [account.isNewUser] - Whether Google makes the account at this sign-in.
 * @param {() => string|null} [refusal] - Asked at each trip: the code of the error it ends with, null for none.
 * @returns {Object<string, object|Function>}
 */
const googleTrip = ({ email = 'google@brand.test', isNewUser = false } = {}, refusal = () => null) => ({
  [AUTH.bridge]: { body: bridgeScript() },
  [AUTH.handler]: ({ query }) => ({ body: handlerPage(query, refusal()) }),
  [AUTH.idp]: { json: { ...session({ uid: email, email }).json, localId: email, email, providerId: 'google.com', isNewUser, rawUserInfo: '{}' } },
});

// What the SDK leaves in the tab's sessionStorage before it sends it to a provider.
const REDIRECT_PENDING = { [`firebase:pendingRedirect:${CLOUD.config.apiKey}:[DEFAULT]`]: '"true"' };

module.exports = {
  googleAuth, googleTrip, returnFromProvider, session, claimsOf, AUTH, EMULATED_AUTH, DEV_PORTS, CLOUD, REDIRECT_PENDING,
};
