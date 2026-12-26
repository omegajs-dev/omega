// Sign-in: the desktop's part of the ONE sign-in every target runs on, @omega.js/client's
// createSignIn(). The website opens in the person's own browser, never in a window of the
// app, and the answer comes to the `auth/token` route (lib/deep-link.js): as a link of the
// app's type when packaged, else through a server on this computer, since no system knows
// the type of a development app. The trip: docs/desktop/auth.md.

const http = require('http');
const { pageOf } = require('@omega.js/client/modules/page-of.js');
const { shownLink } = require('@omega.js/client/modules/shown-link.js');
const { createSignIn } = require('@omega.js/client/modules/sign-in.js');
const { sitePage } = require('@omega.js/client/modules/site-page.js');
const { escapeHtml } = require('@omega.js/client/modules/vert-document.js');
const { websiteRoute } = require('../utils/url-helpers.js');
const LoggerLite = require('./logger-lite.js');

const logger = new LoggerLite('sign-in');

const ANSWER_PATH = '/auth/token';

/**
 * Build the main process's sign-in.
 * @param {object} omega - the main-process instance.
 * @returns {{start: Function, finish: Function, cancel: Function, waiting: Function}}
 */
function desktopSignIn(omega) {
  // The server's address, asked for by the first sign-in of a development run
  let server = null;

  return createSignIn({
    site: () => omega.getWebsiteUrl(),
    open: openInBrowser,
    returnUrl: async () => {
      if (omega.isProduction()) {
        return answerLink(omega);
      }

      // One that did not start is not kept: the next press tries again
      server ??= startServer(omega).catch((e) => {
        server = null;
        throw e;
      });
      return `${await server}${ANSWER_PATH}`;
    },
    store: omega.storage,
    signIn: (token) => omega.auth.signInWithCustomToken(token),
    waits: (waiting) => omega.ipc.broadcast('desktop:auth:sign-in-waiting', { waiting }),
    logger,
  });
}

// Read off electron at call time, so a test that swaps shell.openExternal sees the call.
// Its own error can hold the whole address, and a log must not have the one-time value.
async function openInBrowser(url) {
  try {
    await require('electron').shell.openExternal(url);
  } catch (e) {
    throw new Error(`this computer did not open ${shownLink(url)} in a browser`);
  }

  logger.log(`opened ${shownLink(url)} in the browser`);
}

// The address of the app's own route for an answer
function answerLink(omega) {
  return `${omega.config.brand.id}://auth/token`;
}

/**
 * The server an answer comes to in development and in tests. It checks nothing: it hands
 * each answer to the `auth/token` route like a real link, and the library judges it there.
 * It stays up until the app quits, so a second sign-in uses the same one.
 * @param {object} omega - the main-process instance.
 * @returns {Promise<string>} its address, `http://127.0.0.1:<port>`.
 */
async function startServer(omega) {
  const server = http.createServer((req, res) => {
    const address = URL.parse(req.url, 'http://127.0.0.1');

    if (address?.pathname !== ANSWER_PATH) {
      res.writeHead(404, { Connection: 'close' });
      res.end();
      return;
    }

    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' });
    res.end(answerPage(omega.config.brand.name));

    omega.deepLink.dispatch(`${answerLink(omega)}${address.search}`);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const { port } = server.address();
  logger.log(`answers of a development run come to 127.0.0.1:${port}`);
  return `http://127.0.0.1:${port}`;
}

// What the browser's tab says. Its own address held the token, so the page takes that out.
function answerPage(appName) {
  const app = escapeHtml(appName);

  return `<!doctype html><html><head><meta charset="utf-8"><title>${app}</title>
<script>history.replaceState(null, '', '${ANSWER_PATH}')</script>
<style>body{font-family:-apple-system,system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#111;color:#eee}</style>
</head><body><main>You can close this tab and go back to ${app}.</main></body></html>`;
}

/**
 * Send every window that shows the website along with the app's session. The website has a
 * session of its own, so the window goes through its `/signin` and comes back to its page.
 * A window that shows anything else is left alone.
 * @param {object} omega - the main-process instance.
 * @param {{authCustomToken: string}|{authSignout: string}} params - what `/signin` does first.
 */
function sendSiteWindows(omega, params) {
  const windows = require('electron').BrowserWindow.getAllWindows()
    .filter((win) => !win.isDestroyed());

  for (const win of windows) {
    const route = websiteRoute(omega, win.webContents.getURL());

    if (route === null) {
      continue;
    }

    const page = new URL(win.webContents.getURL());
    const address = sitePage(omega.getWebsiteUrl(), '/signin');
    // One that is signing in already goes on to its page, not back to the form
    const returnUrl = pageOf(route) === '/signin' ? page.searchParams.get('returnUrl') : page.href;

    Object.entries({ ...params, ...(returnUrl ? { returnUrl } : {}) })
      .forEach(([name, value]) => address.searchParams.set(name, value));

    // The code alone: the message holds the address, and the address the token
    win.loadURL(address.href).catch((e) => logger.log(`a window's load of the website's /signin ended early: ${e.code}`));
  }
}

module.exports = { desktopSignIn, sendSiteWindows };
