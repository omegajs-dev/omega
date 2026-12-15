// Auth Flow: the sign-in round trip, `omega.openAuthFlow()`, in the user's REAL
// default browser, never an embedded window (docs/desktop/environment-detection.md).
//
// Only the RETURN CHANNEL differs: a packaged app owns `<brand.id>://` with the OS,
// while dev cannot register it, so the token comes back to a ONE-SHOT listener on
// 127.0.0.1 and into the SAME deep-link pipeline. A wrong nonce gets a 400 and the
// listener stays up for the real return. openAuthFlow() resolves once the flow is
// LAUNCHED, not when the user is signed in.

const crypto = require('crypto');
const http = require('http');
const LoggerLite = require('./logger-lite.js');

const logger = new LoggerLite('auth-flow');

// Generous — the user may be typing credentials in the browser.
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;

const authFlow = {
  _initialized: false,
  _omega:       null,
  _pending:     null,   // { server, nonce, timer, port } — the one in-flight dev listener

  initialize(omega) {
    if (authFlow._initialized) {
      return;
    }
    authFlow._omega = omega;
    authFlow._initialized = true;
  },

  // Open the sign-in flow in the user's default browser. Resolves once the flow is
  // launched — NOT when the user finishes signing in.
  async open(options) {
    const omega = authFlow._omega;
    options = options || {};

    // Production: the OS routes the custom scheme back to us — plain external open.
    if (omega.isProduction()) {
      const url = omega.getAuthUrl();
      require('electron').shell.openExternal(url);
      logger.log(`production — opened ${url}`);
      return { url };
    }

    // Dev/test: loopback return channel. One flow at a time.
    authFlow.cancel();

    const nonce = crypto.randomBytes(16).toString('hex');
    const server = http.createServer((req, res) => authFlow._handleRequest(req, res));

    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const port = server.address().port;

    const timer = setTimeout(() => {
      logger.warn('loopback listener timed out waiting for the browser return — closing.');
      authFlow.cancel();
    }, options.timeoutMs || DEFAULT_TIMEOUT_MS);
    if (timer.unref) timer.unref();

    authFlow._pending = { server, nonce, timer, port };

    const returnUrl = `http://127.0.0.1:${port}/auth/token?state=${nonce}`;
    const url = omega.getAuthUrl(null, returnUrl);
    require('electron').shell.openExternal(url);
    logger.log(`dev — loopback listener on 127.0.0.1:${port}, opened ${url}`);
    return { url, port };
  },

  // Tear down the pending dev listener (idempotent).
  cancel() {
    const pending = authFlow._pending;
    if (!pending) {
      return;
    }
    authFlow._pending = null;
    clearTimeout(pending.timer);
    try {
      pending.server.close();
      // close() alone leaves kept-alive sockets serving requests on a dead listener —
      // drop the idle ones so teardown is real (every response also sends
      // Connection: close, so nothing stays active past its reply).
      if (pending.server.closeIdleConnections) pending.server.closeIdleConnections();
    } catch (e) { /* already closed */ }
  },

  _handleRequest(req, res) {
    const omega = authFlow._omega;
    const pending = authFlow._pending;
    const url = new URL(req.url, 'http://127.0.0.1');

    if (url.pathname !== '/auth/token') {
      res.writeHead(404, { Connection: 'close' });
      res.end();
      return;
    }

    const state = url.searchParams.get('state');
    const token = url.searchParams.get('authToken');

    // Nonce mismatch or missing token → reject, but KEEP the listener up: the
    // legitimate browser return may still be coming.
    if (!pending || state !== pending.nonce || !token) {
      logger.warn('loopback return rejected (bad state or missing authToken).');
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' });
      res.end(authFlow._page('Sign-in failed', 'The sign-in response was invalid. Return to the app and try again.'));
      return;
    }

    // Valid return: reply, tear down, then feed the SAME pipeline production uses.
    const appName = omega.config?.brand?.name || 'the app';
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' });
    res.end(authFlow._page('Signed in', `You can close this tab and return to ${appName}.`));
    authFlow.cancel();

    const brandId = omega.config.brand.id;
    omega.deepLink.dispatch(`${brandId}://auth/token?authToken=${encodeURIComponent(token)}`);

    // The browser held focus during sign-in — bring the app back to the front,
    // mirroring what a real OS deep-link arrival does. windows.show is the
    // stealth-aware surface (raw win.show() would flash windows during tests).
    omega.windows.show('main');
  },

  _page(title, message) {
    return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>`
      + '<style>body{font-family:-apple-system,system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#111;color:#eee}main{text-align:center}h1{font-size:1.4rem}p{color:#aaa}</style>'
      + `</head><body><main><h1>${title}</h1><p>${message}</p></main></body></html>`;
  },
};

module.exports = authFlow;
