// Deep Link: the roads a link takes into the desktop app, and omega's own routes. What
// happens to a link then (the hold, the order, the wait for a route) is the ONE listener
// every target builds, @omega.js/client's createDeepLink(). macOS brings a link as
// `open-url`; Windows and Linux put it on a start line, the app's own or that of a second
// launch. The roads: docs/desktop/deep-link.md. The API and the ctx: docs/client/deep-link.md.

const { createDeepLink } = require('@omega.js/client/modules/deep-link.js');
const { shownLink } = require('@omega.js/client/modules/shown-link.js');
const { resolvedBrandHost, resolvedBrandPath } = require('@omega.js/config/brand-host');
const { shownArgv } = require('../utils/shown-argv.js');
const LoggerLite = require('./logger-lite.js');
const protocol = require('./protocol.js');

const logger = new LoggerLite('deep-link');

const links = createDeepLink({
  // Asked when a link is handed out, and by getColdStartUrl(), which may come before the config
  accepts: () => {
    const config = deepLink._omega?.config;
    return { schemes: protocol.getSchemes(), host: resolvedBrandHost(config), path: resolvedBrandPath(config) };
  },
  keep: true,
  // A link that came during the start found no window to bring up: the brand has made it by now
  onHandOut: ({ source }) => {
    if (source === 'cold-start') deepLink._surfaceMain('link of the start');
  },
  logger,
});

const deepLink = {
  ...links,

  _initialized: false,
  _omega:       null,
  _listening:   false,   // the roads are open (listenFirst)?

  initialize(omega) {
    if (deepLink._initialized) {
      return;
    }

    deepLink._omega = omega;
    deepLink._registerBuiltins();

    logger.log(`initialize: coldStartUrl=${shownLink(links.getColdStartUrl() || '(none)')} handlers=${links.getHandlers().length}`);
    deepLink._initialized = true;
  },

  // main.js calls this at load: no link is too early, and the framework hears a second
  // launch ahead of every brand listener, one registered before the require included.
  // Outside the main process (plain Node, where `electron` is a path string) there is no
  // app to hear. The start line is searched later, once the config names the link types.
  listenFirst() {
    const { app } = require('electron');
    if (!app || deepLink._listening) return;
    deepLink._listening = true;

    links.take(() => deepLink._extractUrlFromArgv(process.argv), ownLaunch());
    app.prependListener('open-url', deepLink._onOpenUrl);
    app.prependListener('second-instance', deepLink._onSecondInstance);
  },

  // macOS hands every link over here, the one that starts the app included. It logs
  // nothing: before the config is read, runtime.log has no path yet.
  _onOpenUrl(event, url) {
    event.preventDefault();
    deepLink._surfaceMain('open-url');
    links.take(url, ownLaunch());
  },

  // Windows/Linux: another instance launched (the user double-clicked the icon of the
  // running app, or a link arrived). The OS gave us the lock, killed the duplicate, and
  // forwarded its argv here.
  _onSecondInstance(_event, argv, cwd, additionalData) {
    // First, so a quit any later listener asks for waits on this duplicate
    protocol.markForwarding(additionalData?.pid);

    // The event's own argv is Chromium-processed (switches first, the values detached
    // at the end), so the duplicate's REAL command line rides along in the object it
    // passed to requestSingleInstanceLock. The fallback covers a duplicate
    // started by a build from before that object existed.
    const realArgv = Array.isArray(additionalData?.argv) ? additionalData.argv : argv;
    const realCwd  = additionalData?.cwd || cwd;
    const { config } = protocol._omega;
    logger.log(`second-instance argv=${shownArgv(realArgv, config)} eventArgv=${shownArgv(argv, config, realArgv)} cwd=${realCwd}`);

    deepLink._surfaceMain('second-instance');
    links.take(() => deepLink._extractUrlFromArgv(realArgv), { argv: realArgv, cwd: realCwd });
  },

  // The user asked for the app, so its main window comes up, whatever road they came by.
  // Before initialize() it is too early for any window, and for a line in the log.
  _surfaceMain(reason) {
    if (deepLink._omega) deepLink._omega.windows.surfaceMain(reason);
  },

  _registerBuiltins() {
    // auth/token: the answer of a sign-in, from the website's /token page. Whether it
    // is one this app started, omega.auth judges by the whole address.
    links.builtin('auth/token', (ctx) => {
      deepLink._omega.auth.finishSignIn(ctx.url);
    });

    // app/show: surface a named window.
    links.builtin('app/show', (ctx) => {
      deepLink._omega.windows.show(ctx.query.window || 'main');
    });

    // app/quit: graceful quit, through omega.quit() so a warm-start link waits
    // for its forwarding duplicate to exit.
    links.builtin('app/quit', () => {
      deepLink._omega.quit();
    });
  },

  // The link on a start line, or null when it holds none of the app's types. From the
  // end: the link is typically the last argument.
  _extractUrlFromArgv(argv) {
    return argv.findLast((arg) => protocol.isOurScheme(arg)) ?? null;
  },

  // What every `app.relaunch()` is handed: this start line without the app's own links, which
  // the next start would open once more
  _relaunchOptions() {
    return { args: process.argv.slice(1).filter((arg) => !protocol.isOurScheme(arg)) };
  },

  // main.js calls this once every LIB a route touches is up. The links go out one turn after
  // `settled`, the promise of the account, has resolved: a route finds the person signed in.
  // That is always behind initialize().then(), where a brand makes its windows and adds its routes.
  ready(settled) {
    // Ahead of the links themselves: a brand reads it in initialize().then()
    if (links.getColdStartUrl()) {
      deepLink._omega.appState.setLaunchedFromDeepLink(true);
    }

    settled.then(() => links.ready());
  },

  dispatch(url) {
    links.dispatch(url, ownLaunch());
  },
};

// What a link's ctx says of a launch, when it is this process's own
function ownLaunch() {
  return { argv: process.argv, cwd: process.cwd() };
}

module.exports = deepLink;
