/**
 * What the built fixture app does for a link suite, which loads this file at run time by the path
 * its switch holds (test/lib/_link-app.js): OMEGA_TEST_FIXTURE_LINKS is, as JSON, that path under
 * `file`, the routes this app adds and the links it sends itself, each through Electron's own
 * `app`, the way macOS hands one over. What happens is told on stdout, one marked line each.
 *   routes, late  the brand's routes: before the start, and batches from its `.then()` on
 *   sends         links sent as `open-url`: `before`, `during` and `after` the start
 *   holds         how many second launches must be heard before the start goes on
 *   protocols     the brand's extra link types
 *   signIn        an object: omega's own sign-in runs to its end, and with `press` the app starts one
 *   session       main keeps its real Firebase session in `file`, on the Firebase of `cloud`: `token` signs it in, `signsOut` out
 */
const fs = require('node:fs');
const { app, shell } = require('electron');
const { stagedSession } = require('../../dist/vendor/devkit/test/staged-session.js');

// What starts each line the suite reads: `LINE` in test/lib/_link-app.js
const LINE = '__OMEGA_LINKS__';

const tell = (event) => process.stdout.write(`${LINE}${JSON.stringify(event)}\n`);

// Two turns, so a link the app looks at again one turn after a route is added is through
const settled = async () => {
  for (let turn = 0; turn < 2; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

/**
 * Add the routes, send the first links, and answer what the app's own code calls next.
 * @param {object} omega - The instance, not initialized yet.
 * @returns {{config: object|undefined, starting: Function, started: Function}} What `initialize()` takes, and
 *   what runs right after it was called and once it has resolved.
 */
function linkSteps(omega) {
  const { routes, late, sends, holds, protocols, signIn, session } = JSON.parse(process.env.OMEGA_TEST_FIXTURE_LINKS);

  const add = ({ name, on, does }) => omega.deepLink.on(on, (ctx) => {
    const { uid, plan } = omega.auth.user;
    tell({ heard: { by: name, url: ctx.url, source: ctx.source, ...(session && { user: { uid, plan } }) } });
    if (does === 'handles') ctx.handled = true;
    if (does === 'throws') throw new Error('this route fails');
  });
  const send = (url) => app.emit('open-url', { preventDefault() {} }, url);

  // Where omega's own `auth/token` route ends: past it is a sign-in, a suite's own subject
  if (!signIn) {
    omega.auth.finishSignIn = async (link) => {
      tell({ heard: { by: 'omega', link, authUp: omega.auth._initialized === true } });
      return false;
    };
  }

  // Told after the framework's own listener, which hears a second launch first
  app.on('second-instance', () => settled().then(() => tell({ moment: 'second launch' })));
  if (holds > 0) holdStart(holds);
  if (session) keepSession(omega, session.file);
  // The app makes its one window hidden, so a link is what shows it
  app.on('browser-window-created', (event, win) => {
    tellOnceUp(win);
    if (signIn) tellNotice(win);
  });

  routes.forEach(add);
  sends.before.forEach(send);

  return {
    config: (protocols || session) && {
      ...globalThis.OMEGA_BUILD_JSON.config,
      ...(protocols && { protocols }),
      ...(session && { cloud: { provider: 'firebase', ...session.cloud } }),
    },
    starting: () => sends.during.forEach(send),
    async started() {
      // First, ahead of the turn a waiting link is handed out in
      if (signIn) standInSignIn(omega);
      // Read where a brand reads it: in the `.then()`, before a link was handed out
      const opened = { fromLink: omega.appState.launchedFromDeepLink(), coldUrl: omega.deepLink.getColdStartUrl() };
      for (const batch of late) {
        batch.forEach(add);
        await settled();
      }
      await settled();
      sends.after.forEach(send);
      await settled();
      if (signIn?.press) await omega.auth.signIn();
      if (session?.token) {
        await omega.auth.signInWithCustomToken(session.token);
        await new Promise((resolve) => { omega.auth.listen(({ user }) => user.authenticated && resolve()); });
        tell({ moment: 'session kept' });
      }
      if (session?.signsOut) {
        await omega.auth.settled;
        await omega.auth.signOut();
        await new Promise((resolve) => { omega.auth.listen(({ user }) => !user.authenticated && resolve()); });
        tell({ moment: 'signed out' });
      }
      tell({ moment: 'started', ...opened });
    },
  };
}

// The two ends of a sign-in past this machine: the browser it opens, and Google's answer to a token
function standInSignIn(omega) {
  shell.openExternal = async (address) => tell({ moment: 'opened', address });
  omega.auth._firebaseAuth = stagedSession(null);
  omega.auth._firebaseModule = {
    async signInWithCustomToken(session, token) {
      session.currentUser = { uid: 'uid-1', email: 'ada@brand.test', displayName: null, photoURL: null, emailVerified: true, providerData: [] };
      tell({ moment: 'signed in', token });
      return { user: session.currentUser };
    },
  };
}

// A test run keeps no session by itself, so main is handed a store of the suite's: one file it can start again on
function keepSession(omega, file) {
  const { _getFirebaseAuth } = omega.auth;
  const read = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {});
  const write = (entries) => fs.writeFileSync(file, JSON.stringify(entries));

  omega.auth._getFirebaseAuth = () => _getFirebaseAuth.call(omega.auth, {
    name: 'suite',
    available: async () => true,
    getItem: async (key) => read()[key] ?? null,
    setItem: async (key, value) => write({ ...read(), [key]: value }),
    async removeItem(key) {
      const { [key]: gone, ...rest } = read();
      write(rest);
    },
  });
}

// Runs in a window's page: the text of its first notice, once it shows one
const FIRST_NOTICE = `new Promise((resolve) => {
  const look = () => {
    const $notice = document.querySelector('.alert');
    if ($notice) resolve($notice.textContent);
  };
  new MutationObserver(look).observe(document.documentElement, { childList: true, subtree: true });
  look();
})`;

function tellNotice(win) {
  win.webContents.once('did-finish-load', () => {
    win.webContents.executeJavaScript(FIRST_NOTICE)
      .then((text) => tell({ moment: 'notice', text }))
      // The app ended with no notice shown
      .catch(() => {});
  });
}

// A test run brings a window up without the focus, of which macOS tells no `show` event
function tellOnceUp(win) {
  const look = setInterval(() => {
    if (!win.isVisible()) return;
    clearInterval(look);
    tell({ moment: 'window up' });
  }, 50);
  win.once('closed', () => clearInterval(look));
}

// The start waits for Electron: it goes on once that many second launches were heard as well
function holdStart(holds) {
  const { promise: heard, resolve } = Promise.withResolvers();
  let left = holds;
  app.on('second-instance', () => {
    left -= 1;
    if (left === 0) resolve();
  });
  const whenReady = app.whenReady.bind(app);
  app.whenReady = async () => {
    await whenReady();
    tell({ moment: 'held' });
    await heard;
  };
}

module.exports = { linkSteps };
