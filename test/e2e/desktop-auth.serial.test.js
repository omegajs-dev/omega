/**
 * Root e2e: the desktop sign-in in a REAL Electron app, the bundled fixture built for development.
 * A SECOND instance carries a link with a real token that nobody asked for, and nobody is signed in.
 * Then the app's window presses "Sign in"; this lane's own persona (scripts/roster-persona.js) signs
 * in on the real site at the address that opened and presses "Allow", and a second instance brings
 * that answer, so the OS single-instance lock forwards it. Next, "Switch account" in the app's DEV
 * panel, and another account picked in the site's own DEV tab. Main, the window and the panel must
 * follow each time, and a sign-out in main must end them all. Offline: the local stack only. A CI run
 * or OMEGA_SKIP_E2E=1 skips; no electron, no Chrome, or no desktop dist, is a SKIP.
 */
const assert = require('node:assert/strict');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { portsToEnv } = require('@omega.js/config');
const { describe, test, after, steps, applyEnv, mkTmp, suiteTimeout } = require('@omega.js/devkit/test');
const { stopChild } = require('@omega.js/devkit/test/boot-child');
const { chromeMissing } = require('@omega.js/devkit/test/browser');
const { writeRunFacts, RUN_FACTS_ENV } = require('@omega.js/devkit/test/run-facts');

const { startPlaygroundEmulator, stopPlaygroundEmulator, playgroundProjectId, EMULATOR_CASE_TIMEOUT } = require('./_emulator');
const { startPlaygroundWebsite, unaskedToken, allowApp, WEBSITE_CASE_TIMEOUT } = require('./_website');
const { fetchRosterPersona, signInPersona } = require('../../scripts/roster-persona');
const { e2eSkipReason, E2E_BUILD_TIMEOUT, E2E_CASE_TIMEOUT } = require('@omega.js/devkit/test/e2e-harness');

// A cold emulator, the build and the Electron run can pass the kit's 10 minutes for a file.
suiteTimeout(1_200_000);

const ROOT = path.join(__dirname, '..', '..');
const DESKTOP = path.join(ROOT, 'packages', 'desktop');
const APP_CHILD = path.join(DESKTOP, 'dist', 'test', 'runners', 'app-child.js');
const LOG_DIR = path.join(ROOT, '.temp', 'desktop-auth-e2e');
// Every second launch of a run appends to it, so a run starts it over
const SECOND_INSTANCE_LOG = path.join(LOG_DIR, 'second-instance.log');

const BRAND_ID = 'desktop-auth-e2e';

// This lane's own seeded persona, never shared with another suite, and an account the site's DEV
// tab offers, which the lane only signs in to. Each with its seeded plan.
const PERSONA = { localpart: '_test.desktop-auth-e2e', plan: 'basic' };
const PICKED = { localpart: '_test.premium-active', plan: 'premium' };
const API_KEY = 'fake-api-key';

// The run's facts, which the boot drive reads. The in-app cases are no steps of the
// flow, so until the build step writes the app it built, the facts say there is none:
// a failed step skips them too.
applyEnv({ [RUN_FACTS_ENV]: writeRunFacts(mkTmp('desktop-auth-e2e-'), { boot: { skip: 'the app was not built: an earlier step failed' } }) });

/**
 * Why this lane cannot run here, or false: the root e2e skip rule, a Chrome for
 * the site, then the desktop dist and the Electron binary the app runs in.
 * @returns {string|false}
 */
function skipReason() {
  const skipped = e2eSkipReason(process.env) || chromeMissing(ROOT);
  if (skipped) return skipped;
  if (!fs.existsSync(APP_CHILD)) return '@omega.js/desktop has no dist (build it with `npm run prepare -w @omega.js/desktop`)';
  const { resolveElectron, NO_ELECTRON_REASON } = require(APP_CHILD);
  return !resolveElectron(DESKTOP) && NO_ELECTRON_REASON;
}

/**
 * The app's config: a brand of its own, whose people are the playground's.
 * @param {string} projectId - The emulator's project.
 * @returns {object} Its `config/omega.json5`.
 */
const brandConfig = (projectId) => ({
  brand: { id: BRAND_ID, name: 'Desktop Auth E2E', url: 'https://desktop-auth-e2e.test', contact: { email: 'support@desktop-auth-e2e.test' }, images: { icon: '' } },
  cloud: {
    provider: 'firebase',
    // The client boots Messaging in every window, which refuses a config without the last two
    config: { apiKey: API_KEY, projectId, appId: '1:000000000000:web:desktopauthe2e', messagingSenderId: '000000000000' },
  },
  monitoring: { providers: { sentry: { dsn: '' } } },
  analytics: { providers: { google: { id: '' } } },
  targets: { api: { type: 'backend' }, desktop: { type: 'desktop', startup: { mode: 'normal' }, releases: { enabled: false } } },
});

/**
 * The person at a browser, for the app to ask from its own process: it posts the address it opened,
 * with the account to pick on the site when there is one, and is answered with the address the site
 * sends the person back to.
 * @param {{ email: string, password: string }} persona
 * @returns {Promise<object>} The server, on a port of its own.
 */
async function startPerson(persona) {
  const server = http.createServer(async (request, response) => {
    let asked = '';
    for await (const chunk of request) asked += chunk;
    const { opened, picked } = JSON.parse(asked);
    try {
      response.end(await allowApp(opened, persona, picked));
    } catch (error) {
      response.writeHead(500).end(error.stack);
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server;
}

describe('desktop auth e2e (real Electron app, real deep link, main + renderer)', { skip: skipReason() }, () => {
  // Only a lane that runs loads the desktop door, which reads the desktop dist.
  const { inApp } = require('@omega.js/desktop/test');
  const { builtApp, bootBuiltApp } = require(path.join(DESKTOP, 'test', 'lib', '_built-app.js'));
  const step = steps();

  let emulator = null;
  let website = null;
  let ports = null;
  let projectId = null;
  let signIn = null;
  let picked = null;
  let person = null;

  after(async () => {
    if (person) {
      person.closeAllConnections();
      await new Promise((resolve) => person.close(resolve));
    }
    await stopChild(website?.child);
    await stopPlaygroundEmulator(emulator);
  });

  test('playground emulator boots (auth, firestore, functions, hosting) and seeds its personas', { timeout: EMULATOR_CASE_TIMEOUT }, step(async (t) => {
    // --no-https: the app speaks plain http to the port it is built with; an mkcert-fronted
    // stack would move plain hosting off it.
    ({ child: emulator, ports } = await startPlaygroundEmulator({ logDir: LOG_DIR, args: ['--no-https'] }));
    t.diagnostic(`hosting :${ports.hosting}, auth :${ports.auth}`);
  }));

  test('the playground website serves through the real `omega dev`', { timeout: WEBSITE_CASE_TIMEOUT }, step(async (t) => {
    website = await startPlaygroundWebsite({ logDir: LOG_DIR });
    t.diagnostic(website.siteUrl);
  }));

  test('the roster offers both personas, and the backend mints a custom token for this lane\'s that no app asked for', { timeout: E2E_CASE_TIMEOUT }, step(async (t) => {
    projectId = playgroundProjectId();
    const apiBase = `http://127.0.0.1:${ports.hosting}`;
    const lane = { apiBase, localpart: PERSONA.localpart };
    const user = await signInPersona({ ...lane, authPort: ports.auth, firebaseConfig: { apiKey: API_KEY, projectId } });

    signIn = { uid: user.uid, email: user.email, unasked: await unaskedToken(apiBase, user) };
    picked = await fetchRosterPersona({ apiBase, localpart: PICKED.localpart });
    person = await startPerson(await fetchRosterPersona(lane));
    t.diagnostic(`${user.email}, uid ${user.uid}`);
  }));

  test('the app is built for development, its env handed to it', { timeout: E2E_BUILD_TIMEOUT }, step(async () => {
    // The app's brand records in a scratch home; the playground emulator keeps the
    // real one, which finds its parent.
    const OMEGA_HOME = mkTmp('desktop-auth-e2e-home-');
    const root = await builtApp({ ports, files: { 'config/omega.json5': JSON.stringify(brandConfig(projectId)) }, vars: { OMEGA_HOME } });

    // The app is a brand of its own, and the site the playground's: main opens it at
    // OMEGA_E2E_SITE. Set once for the file's own process, whose env the app child takes: the
    // ports and the token exist only from here on, and nothing puts them back.
    applyEnv({
      OMEGA_HOME,
      ...portsToEnv(ports),
      OMEGA_HTTPS_PORT: undefined,
      OMEGA_E2E_LINK: `${BRAND_ID}://auth/token`,
      OMEGA_E2E_SITE: website.siteUrl,
      OMEGA_E2E_PERSON: `http://127.0.0.1:${person.address().port}`,
      OMEGA_E2E_UNASKED_TOKEN: signIn.unasked,
      OMEGA_E2E_FIRST: JSON.stringify({ ...PERSONA, email: signIn.email }),
      OMEGA_E2E_PICKED: JSON.stringify({ ...PICKED, email: picked.email }),
      OMEGA_E2E_APP_CHILD: APP_CHILD,
      OMEGA_E2E_SECOND_INSTANCE_LOG: SECOND_INSTANCE_LOG,
    });
    fs.writeFileSync(SECOND_INSTANCE_LOG, '');
    // Last, so a failure above leaves the in-app cases skipped.
    bootBuiltApp(root);
  }));

  // What the app holds once all of it is signed in as an account, each half from a record it has
  // read: a sign-in alone reads as the free plan too, and says it is stale.
  const allOf = ({ plan }, { email }) => {
    const held = { email, plan, stale: false };
    return { main: held, window: held, panel: `${email} · ${plan}` };
  };

  // These run INSIDE the booted app's main process: the frame is sent as text, so a
  // case reaches what it is handed and `process.env`, set by the step above.
  inApp('boot', ({ test: inAppTest, before: inAppBefore, waitFor, omega, appRoot, frameworkDistRoot, require }) => {
    // The longest wait is a function's first call after a cold start
    const WAIT = { timeout: 90000, interval: 500 };
    const opened = [];       // each address the app opened in the person's browser
    const judged = [];       // what the app's sign-in made of each address, in order
    const dispatched = [];   // each link the pipeline handed out, as a brand's route sees it
    const uidOfMain = () => omega.auth._firebaseAuth.currentUser?.uid ?? null;
    let win = null;
    let run = null;
    let palette = null;

    inAppBefore(async () => {
      omega.config.dev = { ...omega.config.dev, origin: process.env.OMEGA_E2E_SITE };
      // The developer's own browser stays shut: the person has one of theirs
      require('electron').shell.openExternal = async (address) => { opened.push(address); };
      // Both only watch: the app's own route and its own sign-in do the work
      omega.deepLink.on('auth/token', ({ source, query }) => { dispatched.push({ source, hasToken: Boolean(query.authToken) }); });
      const { finishSignIn } = omega.auth;
      omega.auth.finishSignIn = async (address) => {
        const signedIn = await finishSignIn.call(omega.auth, address);
        judged.push(signedIn);
        return signedIn;
      };

      const helpers = require(require('path').join(frameworkDistRoot, '..', 'test', 'lib', '_palette-view.js'));
      ({ run } = helpers);
      palette = helpers.paletteView({ omega, waitFor });
      win = await waitFor(() => omega.windows.get('main'));
      // A press reaches a window that is on screen alone; a test run draws it invisible
      omega.windows.show('main');
      await palette.attach(win);
    });

    /**
     * Launch the app a second time with `link` on its start line, and answer what the running one made
     * of it. The OS single-instance lock forwards the line to us, and the duplicate quits itself.
     */
    const launchAgain = async (link) => {
      const env = { ...process.env };
      // With the last one set the duplicate boots as plain node, `electron.app` is undefined, and
      // it dies before it can hand us its argv.
      ['OMEGA_TEST_BOOT', 'OMEGA_TEST_BOOT_HARNESS', 'OMEGA_TEST_BOOT_SPEC', 'ELECTRON_RUN_AS_NODE'].forEach((name) => { delete env[name]; });
      // A testing run wipes its userData at boot, and Electron's single-instance
      // lock LIVES there: without this the duplicate deletes our lock.
      env.OMEGA_TEST_KEEP_USERDATA = '1';
      const log = require('fs').openSync(process.env.OMEGA_E2E_SECOND_INSTANCE_LOG, 'a');
      // The duplicate boots the SAME app the primary booted, its args from the
      // drivers' own helper, so a Linux CI run gets the same --no-sandbox.
      // In the primary's own data folder, where the lock it has to lose is.
      const { electronArgs, testProfile } = require(process.env.OMEGA_E2E_APP_CHILD);
      const child = require('child_process').spawn(process.execPath, [...electronArgs(appRoot, { env, profile: testProfile(process.cwd()) }), link], {
        cwd: appRoot,
        env,
        stdio: ['ignore', log, log],
      });
      const exited = new Promise((resolve) => child.on('exit', () => resolve(true)));

      const before = judged.length;
      try {
        await waitFor(() => judged.length > before, { timeout: 60000, interval: 500 });
        await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 15000))]);
        return judged.at(-1);
      } finally {
        // If forwarding is broken the duplicate never loses the lock and never
        // quits on its own: reap it so a failing run leaves no orphan Electron.
        if (child.exitCode === null) child.kill('SIGKILL');
      }
    };

    /** The person's turn on the site the app has opened, and a second instance that brings their answer. */
    const answer = async (picked) => {
      const answered = await fetch(process.env.OMEGA_E2E_PERSON, { method: 'POST', body: JSON.stringify({ opened: opened.at(-1), picked }) });
      const address = await answered.text();
      if (!answered.ok) throw new Error(`the person never got an answer: ${address}`);

      // A development app is answered on its local server; a packaged one by this link, with the same query
      return launchAgain(`${process.env.OMEGA_E2E_LINK}${new URL(address).search}`);
    };

    const accountOf = ({ user, state }) => ({ email: user.email, plan: user.plan, stale: state ? state.stale : null });

    /** Who main, the window and the panel each say is signed in, once that is <account>, or as it stands. */
    const everywhere = async ({ email, plan }) => {
      const inWindow = () => run(win.webContents, () => {
        const { user, state } = window.__omegaInstance.auth;
        return { email: user.email, plan: user.plan, stale: state ? state.stale : null };
      });
      const isIt = (held) => held.email === email && held.plan === plan && held.stale === false;
      await waitFor(async () => isIt(accountOf(omega.auth)) && isIt(await inWindow()), WAIT).catch(() => {});
      return { main: accountOf(omega.auth), window: await inWindow(), panel: await palette.whoIs(win, `${email} · ${plan}`) };
    };

    inAppTest('main-process auth is live on the emulator, not yet the persona', { timeout: 30000 }, async () => {
      return {
        initialized: omega._initialized,
        // Firebase actually loaded (an empty cloud.config leaves auth in no-op
        // mode, which would make every assertion below vacuous).
        firebaseLoaded: Boolean(omega.auth._firebaseAuth),
        testing: omega.isTesting(),
        currentUid: uidOfMain(),
      };
    }, (value) => assert.deepStrictEqual(value, { initialized: true, firebaseLoaded: true, testing: true, currentUid: null }));

    // The token is a real one that Firebase would take: only the app's own rule turns it away.
    inAppTest('a REAL second instance with a link nobody asked for signs nobody in', { timeout: 150000 }, async () => {
      const signedIn = await launchAgain(`${process.env.OMEGA_E2E_LINK}?authToken=${process.env.OMEGA_E2E_UNASKED_TOKEN}`);
      return { signedIn, uid: uidOfMain(), dispatched: dispatched.splice(0) };
    }, (value) => assert.deepStrictEqual(value, { signedIn: false, uid: null, dispatched: [{ source: 'warm-start', hasToken: true }] }));

    inAppTest('the window presses "Sign in", the persona presses "Allow" on the site, and a REAL second instance brings the answer: main signs in as them and has their account', { timeout: 300000 }, async () => {
      // Main has to read the account over the backend by itself: no window's word on it counts
      const { _handleAccountResolved } = omega.auth;
      omega.auth._handleAccountResolved = () => ({ accepted: false });
      try {
        await waitFor(() => run(win.webContents, () => window.__omegaInstance.signIn()), { timeout: 30000 });
        const signedIn = await answer();
        const { user, stale } = await waitFor(() => omega.auth.user.authenticated && omega.auth.state, { timeout: 30000 });
        // Whether they agreed is in their record alone: a sign-in that was not read says no
        return { signedIn, uid: uidOfMain(), account: { uid: user.uid, email: user.email, agreed: user.agreed, stale }, dispatched };
      } finally {
        omega.auth._handleAccountResolved = _handleAccountResolved;
      }
    }, (value) => assert.deepStrictEqual(value, {
      signedIn: true,
      uid: signIn.uid,
      account: { uid: signIn.uid, email: signIn.email, agreed: true, stale: false },
      dispatched: [{ source: 'warm-start', hasToken: true }],
    }));

    // Each learned of the sign-in ONLY through the real desktop:auth:sign-in-with-token broadcast.
    inAppTest('the window and the DEV panel show the same persona, on their plan', { timeout: 120000 }, () => (
      everywhere(JSON.parse(process.env.OMEGA_E2E_FIRST))
    ), (value) => assert.deepStrictEqual(value, allOf(PERSONA, signIn)));

    inAppTest('"Switch account" in the panel opens the site, and another account picked in the site\'s DEV tab takes over main, the window and the panel, on its plan', { timeout: 400000 }, async () => {
      const account = JSON.parse(process.env.OMEGA_E2E_PICKED);
      const before = opened.length;
      await palette.open(win);
      await palette.press(win, 'Switch account');
      await waitFor(() => opened.length > before, { timeout: 30000 });

      const signedIn = await answer(account.localpart);
      return { signedIn, held: await everywhere(account) };
    }, (value) => assert.deepStrictEqual(value, { signedIn: true, held: allOf(PICKED, picked) }));

    inAppTest('a sign-out ends main\'s session, and the window and the panel follow the broadcast', { timeout: 60000 }, async () => {
      const uidOfWindow = () => run(win.webContents, () => window.__omegaInstance.firebaseAuth.currentUser?.uid ?? null);
      // Both sides start signed in, so the sign-out below cannot pass vacuously
      const before = { main: uidOfMain() !== null, window: await uidOfWindow() !== null };

      const { success } = await omega.auth.signOut();
      const main = { uid: uidOfMain(), authenticated: omega.auth.user.authenticated };
      await waitFor(async () => (await uidOfWindow()) === null, { timeout: 30000, interval: 500 }).catch(() => {});

      return { before, success, main, window: await uidOfWindow(), panel: await palette.whoIs(win, 'Signed out') };
    }, (value) => assert.deepStrictEqual(value, {
      before: { main: true, window: true },
      success: true,
      main: { uid: null, authenticated: false },
      window: null,
      panel: 'Signed out',
    }));
  });
});
