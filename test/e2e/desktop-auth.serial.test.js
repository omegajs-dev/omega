/**
 * Root e2e: the desktop sign-in in a REAL Electron app.
 * The emulator seeds its personas; this lane's own (scripts/roster-persona.js)
 * is minted a custom token; a consumer app staged from @omega.js/desktop's
 * fixture builds and boots; a SECOND instance carries
 * `<brand.id>://auth/token?authToken=` so the OS single-instance lock forwards
 * it through the real deep-link pipeline. Main's session and the renderer's own
 * Firebase must both land on the persona, and a sign-out in main must end both
 * (the renderer through the real broadcast). Offline: emulator only.
 * A CI run or OMEGA_SKIP_E2E=1 skips; no electron, or no desktop dist, is a SKIP.
 */
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const {
  describe, test, after, steps, applyEnv, ownEnv, mkTmp, suiteTimeout, SPAWN_TIMEOUT,
} = require('@omega.js/devkit/test');
const { tableForStop } = require('@omega.js/devkit/stop-signals');
const { writeRunFacts, RUN_FACTS_ENV } = require('@omega.js/devkit/test/run-facts');

const { startPlaygroundEmulator, stopPlaygroundEmulator, playgroundProjectId, EMULATOR_CASE_TIMEOUT } = require('./_emulator');
const { mintPersonaToken } = require('../../scripts/roster-persona');
const { e2eSkipReason, E2E_BUILD_TIMEOUT } = require('@omega.js/devkit/test/e2e-harness');

// A cold emulator, gulp and Electron run can pass the kit's 10 minutes for a file.
suiteTimeout(1_200_000);

const ROOT = path.join(__dirname, '..', '..');
const DESKTOP = path.join(ROOT, 'packages', 'desktop');
const DESKTOP_DIST = path.join(DESKTOP, 'dist');
const DESKTOP_RUNNERS = path.join(DESKTOP_DIST, 'test', 'runners');
const FIXTURE = path.join(DESKTOP, 'src', 'test', 'fixtures', 'consumer-app');
// The staged app lives INSIDE packages/desktop on purpose: the fixture resolves
// gulp/esbuild/firebase through the upward node_modules walk, which only reaches
// the desktop package (and the workspace root) from in here.
const STAGE_DIR = path.join(DESKTOP, '.temp', 'desktop-auth-e2e');
const APP_DIR = path.join(STAGE_DIR, 'app');
const LOG_DIR = path.join(ROOT, '.temp', 'desktop-auth-e2e');

const BRAND_ID = 'desktop-auth-e2e';

// This lane's own seeded persona, never shared with another suite
const PERSONA_LOCALPART = '_test.desktop-auth-e2e';
const API_KEY = 'fake-api-key';

// The run's facts, which the boot drive reads. The in-app cases are no steps of the
// flow, so until the build step writes the app it built, the facts say there is none:
// a failed step skips them too.
const FACTS_DIR = mkTmp('desktop-auth-e2e-');
applyEnv({ [RUN_FACTS_ENV]: writeRunFacts(FACTS_DIR, { boot: { skip: 'the app was not built: an earlier step failed' } }) });

/**
 * Why this lane cannot run here, or false: the root e2e skip rule, then the
 * Electron binary and the desktop dist the boot run needs.
 * @returns {string|false}
 */
function skipReason() {
  const skipped = e2eSkipReason(process.env);
  if (skipped) return skipped;
  try {
    const electronBin = require(require.resolve('electron', { paths: [DESKTOP] }));
    if (!electronBin || !fs.existsSync(electronBin)) throw new Error(`the electron binary is not installed at ${electronBin}`);
  } catch (error) {
    return `${error.message} (install it with \`npm install\` at the monorepo root)`;
  }
  if (!fs.existsSync(path.join(DESKTOP_RUNNERS, 'boot-app.js'))) {
    return `@omega.js/desktop has no dist at ${path.relative(ROOT, DESKTOP_DIST)} (build it with \`npm run prepare -w @omega.js/desktop\`)`;
  }
  return false;
}

// -- The staged consumer app ------------------------------------------------

// Copy the bundled fixture and apply the two test-time overrides. Everything
// else (main.js, preload, views, styles) is the fixture verbatim, so what
// boots here is the same consumer shape the desktop boot suite proves.
function stageApp({ projectId, apiKey, ports }) {
  fs.rmSync(APP_DIR, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(APP_DIR), { recursive: true });
  fs.cpSync(FIXTURE, APP_DIR, {
    recursive: true,
    filter: (src) => !/[\\/](node_modules|dist|logs)$/.test(src),
  });

  fs.writeFileSync(path.join(APP_DIR, 'package.json'), `${JSON.stringify({
    name: 'desktop-auth-e2e-consumer',
    version: '1.0.0',
    private: true,
    description: 'Staged @omega.js/desktop consumer for test/e2e/desktop-auth.serial.test.js: generated, never committed.',
    main: 'dist/main.bundle.js',
    // A real consumer always declares its framework: ensureTarget's locality
    // check refuses a target without it. `file:` is the linked-brand
    // shape; from APP_DIR that path is packages/desktop itself.
    devDependencies: { '@omega.js/desktop': 'file:../../..' },
  }, null, 2)}\n`);

  // JSON is valid JSON5: the config loader reads this the same way it reads a
  // hand-written one.
  const config = {
    brand: {
      id: BRAND_ID,
      name: 'Desktop Auth E2E',
      // The .deb target needs a homepage and a maintainer: build-config
      // refuses the config without them, so the staged brand spells both.
      url: 'https://desktop-auth-e2e.test',
      contact: { email: 'support@desktop-auth-e2e.test' },
      images: { icon: '' },
    },
    // The baked word. The RUNNING environment beats it: the boot run
    // names `testing`, main and the renderer both answer it, and the renderer's
    // @omega.js/client connects to the auth/firestore emulators in any
    // non-production environment, reading the ports from `dev.ports`.
    environment: 'development',
    dev: { ports },
    cloud: {
      provider: 'firebase',
      // The renderer's @omega.js/client boots Messaging, which refuses a config
      // without appId and messagingSenderId, so the staged brand carries both
      config: { apiKey, projectId, appId: '1:000000000000:web:desktopauthe2e', messagingSenderId: '000000000000' },
    },
    monitoring: { providers: { sentry: { dsn: '' } } },
    analytics: { providers: { google: { id: '' } } },
    targets: {
      desktop: {
        type: 'desktop',
        startup: { mode: 'normal' },
        releases: { enabled: false },
      },
    },
  };
  fs.writeFileSync(path.join(APP_DIR, 'config', 'omega.json5'), `${JSON.stringify(config, null, 2)}\n`);

  // Renderer entry override: park the instance on window so the lane can read
  // the RENDERER's own auth state (the fixture's entry keeps no reference).
  const rendererEntry = path.join(APP_DIR, 'src', 'assets', 'js', 'components', 'main', 'index.js');
  fs.writeFileSync(rendererEntry, [
    '// Staged for test/e2e/desktop-auth.serial.test.js: the fixture entry plus a window',
    '// handle, so the lane can read this renderer\'s own @omega.js/client auth state.',
    "import omega from '@omega.js/desktop/renderer';",
    '',
    'window.__omegaAuthE2E = omega;',
    'omega.initialize();',
    '',
  ].join('\n'));
}

// Build the staged app for the boot run. The gulp build has no limit of its own, so
// it hears this one as a stop, which ends gulp and everything under it.
async function buildApp(bootFacts, env) {
  const { promise: asked, resolve: ask } = Promise.withResolvers();
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    ask({ signal: 'SIGINT', rows: tableForStop() });
  }, E2E_BUILD_TIMEOUT);
  const facts = await bootFacts(APP_DIR, { stop: { asked }, env }).finally(() => clearTimeout(timer));
  if (late && facts.boot.error) facts.boot.error = `desktop build not finished after ${E2E_BUILD_TIMEOUT / 1000}s`;
  return facts;
}

describe('desktop auth e2e (real Electron app, real deep link, main + renderer)', { skip: skipReason() }, () => {
  // Only a lane that runs loads the desktop door, which reads the desktop dist.
  const { inApp } = require('@omega.js/desktop/test');
  const { bootFacts } = require(path.join(DESKTOP_RUNNERS, 'boot-app.js'));
  const step = steps();

  let emulator = null;
  let ports = null;
  let projectId = null;
  let signIn = null;
  // The built app's own cleanup, run once it is stopped.
  let cleanApp = null;

  after(async () => {
    if (cleanApp) cleanApp();
    await stopPlaygroundEmulator(emulator);
  });

  test('playground emulator boots (auth, functions, hosting) and seeds its personas', { timeout: EMULATOR_CASE_TIMEOUT }, step(async (t) => {
    // --no-https: the app resolves its API base from the OMEGA_*_PORT env channel
    // and speaks plain http to the hosting emulator; an mkcert-fronted stack would
    // move plain hosting off the port the child was told about.
    ({ child: emulator, ports } = await startPlaygroundEmulator({ logDir: LOG_DIR, args: ['--no-https'] }));
    t.diagnostic(`hosting :${ports.hosting}, auth :${ports.auth}`);
  }));

  test('the roster\'s persona signs in with the test password and the backend mints its custom token', step(async (t) => {
    projectId = playgroundProjectId();
    signIn = await mintPersonaToken({
      apiBase: `http://127.0.0.1:${ports.hosting}`,
      authPort: ports.auth,
      firebaseConfig: { apiKey: API_KEY, projectId },
      localpart: PERSONA_LOCALPART,
    });
    t.diagnostic(`${signIn.email}, uid ${signIn.uid}`);
  }));

  test('a consumer app is staged from the bundled fixture', step((t) => {
    stageApp({ projectId, apiKey: API_KEY, ports });
    t.diagnostic(path.relative(ROOT, APP_DIR));
  }));

  test('the staged app builds for the boot run, its facts and env handed to the app', { timeout: E2E_BUILD_TIMEOUT + SPAWN_TIMEOUT }, step(async () => {
    // The staged brand's build and boot record in a scratch home; the playground
    // emulator keeps the real one, which finds its parent.
    const OMEGA_HOME = mkTmp('desktop-auth-e2e-home-');
    const { boot, done } = await buildApp(bootFacts, ownEnv({ OMEGA_HOME }));
    cleanApp = done;
    assert.strictEqual(boot.error, undefined, boot.error);
    assert.strictEqual(boot.skip, undefined, boot.skip);

    // Set once for the file's own process, whose env the app child takes: the
    // ports and the token exist only from here on, and nothing puts them back.
    applyEnv({
      OMEGA_HOME,
      OMEGA_HOSTING_PORT: String(ports.hosting),
      OMEGA_AUTH_PORT: String(ports.auth),
      OMEGA_FUNCTIONS_PORT: String(ports.functions),
      OMEGA_HTTPS_PORT: undefined,
      OMEGA_E2E_SCHEME: BRAND_ID,
      OMEGA_E2E_TOKEN: signIn.token,
      OMEGA_E2E_UID: signIn.uid,
      OMEGA_E2E_EMAIL: signIn.email,
      OMEGA_E2E_ELECTRON_BIN: require(require.resolve('electron', { paths: [DESKTOP] })),
      OMEGA_E2E_APP_CHILD: path.join(DESKTOP_RUNNERS, 'app-child.js'),
      OMEGA_E2E_SECOND_INSTANCE_LOG: path.join(LOG_DIR, 'second-instance.log'),
    });
    // Last, so a failure above leaves the in-app cases skipped.
    writeRunFacts(FACTS_DIR, { projectRoot: APP_DIR, boot });
  }));

  // These run INSIDE the booted app's main process: the frame is sent as text, so a
  // case reaches what it is handed and `process.env`, set by the step above.
  inApp('boot', ({ test: inAppTest, waitFor, omega, appRoot, require }) => {
    inAppTest('main-process auth is live on the emulator, not yet the persona', { timeout: 30000 }, async () => {
      const current = omega.auth._firebaseAuth?.currentUser;
      return {
        initialized: omega._initialized,
        // Firebase actually loaded (an empty cloud.config leaves auth in no-op
        // mode, which would make every assertion below vacuous).
        firebaseLoaded: Boolean(omega.auth._firebaseAuth),
        testing: omega.isTesting(),
        currentUid: current?.uid ?? null,
      };
    }, ({ initialized, firebaseLoaded, testing, currentUid }) => {
      assert.strictEqual(initialized, true);
      assert.strictEqual(firebaseLoaded, true);
      assert.strictEqual(testing, true);
      assert.notStrictEqual(currentUid, signIn.uid);
    });

    inAppTest('a REAL second instance delivers the deep link; main signs in as the persona', { timeout: 150000 }, async () => {
      const { spawn } = require('child_process');
      const url = `${process.env.OMEGA_E2E_SCHEME}://auth/token?authToken=${process.env.OMEGA_E2E_TOKEN}`;

      // Observe the dispatch without claiming it: a consumer handler runs BEFORE
      // the built-in and, leaving ctx.handled false, lets the built-in do the
      // real work. This is how we know the token arrived through the pipeline.
      global.__omega_e2e_dispatch = null;
      omega.deepLink.on('auth/token', (ctx) => {
        global.__omega_e2e_dispatch = { source: ctx.source, url: ctx.url, hasToken: Boolean(ctx.query?.authToken) };
      });

      // The OS single-instance lock forwards this argv to US (second-instance).
      // The duplicate quits itself the moment it loses the lock.
      const env = { ...process.env };
      delete env.OMEGA_TEST_BOOT;
      delete env.OMEGA_TEST_BOOT_HARNESS;
      delete env.OMEGA_TEST_BOOT_SPEC;
      // With this set the duplicate boots as plain node, `electron.app` is
      // undefined, and it dies before it can hand us its argv.
      delete env.ELECTRON_RUN_AS_NODE;
      // A testing run wipes its userData at boot, and Electron's single-instance
      // lock LIVES there: without this the duplicate deletes our lock.
      env.OMEGA_TEST_KEEP_USERDATA = '1';
      const log = require('fs').openSync(process.env.OMEGA_E2E_SECOND_INSTANCE_LOG, 'w');
      // The duplicate boots the SAME staged app the primary booted, its args from
      // the drivers' own helper, so a Linux CI run gets the same --no-sandbox.
      // In the primary's own data folder, where the lock it has to lose is.
      const { electronArgs, testProfile } = require(process.env.OMEGA_E2E_APP_CHILD);
      const child = spawn(process.env.OMEGA_E2E_ELECTRON_BIN, [...electronArgs(appRoot, { env, profile: testProfile(process.cwd()) }), url], {
        cwd: appRoot,
        env,
        stdio: ['ignore', log, log],
      });
      const exited = new Promise((resolve) => child.on('exit', resolve));

      try {
        // Main's own Firebase session: `omega.auth.user` builds from the account a
        // renderer pushes, which needs the Firestore read this lane does not stage
        const user = await waitFor(() => {
          const current = omega.auth._firebaseAuth.currentUser;
          return current?.uid === process.env.OMEGA_E2E_UID && current;
        }, { timeout: 60000, interval: 500 });

        await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 15000))]);
        const dispatch = global.__omega_e2e_dispatch;
        return {
          dispatched: Boolean(dispatch),
          source: dispatch?.source ?? null,
          hasToken: dispatch?.hasToken ?? null,
          uid: user.uid,
          email: user.email,
        };
      } finally {
        // If forwarding is broken the duplicate never loses the lock and never
        // quits on its own: reap it so a failing run leaves no orphan Electron.
        if (child.exitCode === null) child.kill('SIGKILL');
      }
    }, ({ dispatched, source, hasToken, uid, email }) => {
      assert.strictEqual(dispatched, true);
      assert.strictEqual(source, 'warm-start');
      assert.strictEqual(hasToken, true);
      assert.strictEqual(uid, signIn.uid);
      assert.strictEqual(email, signIn.email);
    });

    inAppTest('the renderer reflects the same persona (own Firebase + main over IPC)', { timeout: 90000 }, async () => {
      const { BrowserWindow } = require('electron');
      const win = omega.windows.get('main') || BrowserWindow.getAllWindows()[0];
      const windowLive = Boolean(win && !win.isDestroyed());

      // The renderer learned about the sign-in ONLY through the real
      // desktop:auth:sign-in-with-token broadcast; nothing pushes it here.
      const read = () => win.webContents.executeJavaScript(`(async () => {
        const instance = window.__omegaAuthE2E;
        const rendererUid = instance?.firebaseAuth?.currentUser?.uid || null;
        const mainUser = await window.desktop.ipc.invoke('desktop:auth:get-user').catch(() => null);
        return { rendererUid, mainUid: mainUser?.uid || null };
      })()`);

      const state = await waitFor(async () => {
        const seen = await read();
        return seen?.rendererUid === process.env.OMEGA_E2E_UID && seen;
      }, { timeout: 60000, interval: 500 });

      return { windowLive, rendererUid: state.rendererUid, mainUid: state.mainUid };
    }, ({ windowLive, rendererUid, mainUid }) => {
      assert.strictEqual(windowLive, true);
      assert.strictEqual(rendererUid, signIn.uid);
      assert.strictEqual(mainUid, signIn.uid);
    });

    inAppTest('a sign-out ends main\'s session and the renderer follows the broadcast', { timeout: 60000 }, async () => {
      const { BrowserWindow } = require('electron');
      const win = omega.windows.get('main') || BrowserWindow.getAllWindows()[0];
      const readRendererUid = () => win.webContents.executeJavaScript(
        '(window.__omegaAuthE2E?.firebaseAuth?.currentUser?.uid || null)',
      ).catch(() => 'unreadable');

      // Both sides start on the persona, so the sign-out below cannot pass vacuously
      const mainUidBefore = omega.auth._firebaseAuth.currentUser?.uid ?? null;
      const rendererUidBefore = await readRendererUid();

      const result = await omega.auth.signOut();
      const mainUidAfter = omega.auth._firebaseAuth.currentUser?.uid ?? null;
      const authenticated = omega.auth.user.authenticated;

      // The renderer signs out ONLY on the desktop:auth:sign-out broadcast
      const rendererSignedOut = await waitFor(async () => (await readRendererUid()) === null, { timeout: 30000, interval: 500 });

      return { mainUidBefore, rendererUidBefore, signOutSuccess: result.success, mainUidAfter, authenticated, rendererSignedOut };
    }, ({ mainUidBefore, rendererUidBefore, signOutSuccess, mainUidAfter, authenticated, rendererSignedOut }) => {
      assert.strictEqual(mainUidBefore, signIn.uid);
      assert.strictEqual(rendererUidBefore, signIn.uid);
      assert.strictEqual(signOutSuccess, true);
      assert.strictEqual(mainUidAfter, null);
      assert.strictEqual(authenticated, false);
      assert.strictEqual(rendererSignedOut, true);
    });
  });
});
