/**
 * Root e2e: the extension sign-in in a REAL Chrome.
 * The emulator boots and seeds its personas, then the playground extension
 * builds as a TESTING build (after the boot, so the live ports are baked in).
 * This lane's own persona (scripts/roster-persona.js) is minted a custom token;
 * a brand-host tab carrying `?authToken=` signs the background SW in; the
 * popup's `omega:syncAuth` gets a FRESH token for the same uid; a popup opened
 * afterwards renders signed in. Then the worker saves a note, Chrome stops it,
 * and a `notes:count` from a document with no omega context wakes it: the
 * restored session counts the note. Last, a page that crashes mid-ask fails the ask at
 * once. Offline: the brand host maps to 127.0.0.1. CI, OMEGA_SKIP_E2E=1 or no Chrome skips.
 */
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const {
  describe, test, after, steps, applyEnv, mkTmp, SPAWN_TIMEOUT,
} = require('@omega.js/devkit/test');
const { writeJson } = require('@omega.js/devkit/write-json');
const { writeRunFacts, RUN_FACTS_ENV } = require('@omega.js/devkit/test/run-facts');

const { startPlaygroundEmulator, stopPlaygroundEmulator, playgroundProjectId, EMULATOR_CASE_TIMEOUT } = require('./_emulator');
const { mintPersonaToken } = require('../../scripts/roster-persona');
const { e2eSkipReason, E2E_BUILD_TIMEOUT } = require('@omega.js/devkit/test/e2e-harness');

const ROOT = path.join(__dirname, '..', '..');
const EXTENSION_DIST = path.join(ROOT, 'packages', 'extension', 'dist');
const EXTENSION_RUNNERS = path.join(EXTENSION_DIST, 'test', 'runners');
const EXTENSION_APP = path.join(ROOT, 'brands', 'playground-omega', 'targets', 'extension');
const PACKAGED_DIR = path.join(EXTENSION_APP, 'packaged', 'chrome', 'raw');
const LOG_DIR = path.join(ROOT, '.temp', 'extension-auth-e2e');
const EXTENSION_DIR = path.join(LOG_DIR, 'extension');

// The snapshot is the ONE `build.js` at the artifact's root, so this lane reads
// it back the way a browser does: by running the file.
const { readBakedBuildJson } = require(path.join(ROOT, 'packages', 'extension', 'src', 'gulp', 'tasks', 'utils', 'build-json.js'));
const { whileLive } = require('@omega.js/devkit/cdp-live');
const { callPage } = require('@omega.js/devkit/test/page-call');
const { resolvePuppeteer } = require('@omega.js/devkit/test/browser');

// This lane's own seeded persona, never shared with another suite
const PERSONA_LOCALPART = '_test.extension-auth-e2e';

// The run's facts, which `extension()` reads: none staged until the staging step says where.
const FACTS_DIR = mkTmp('extension-auth-e2e-');
applyEnv({ [RUN_FACTS_ENV]: writeRunFacts(FACTS_DIR, { boot: { error: 'the extension was not staged' } }) });

const WORKER_ATTACH_TIMEOUT = 30000;

const stripAnsi = (text) => text.replace(/\x1B\[[0-9;]*m/g, '');

/**
 * Why this lane cannot run here, or false: the root e2e skip rule, puppeteer's
 * Chrome, then the extension dist `extension()` reads.
 * @returns {string|false}
 */
function skipReason() {
  const skipped = e2eSkipReason(process.env);
  if (skipped) return skipped;
  try {
    resolvePuppeteer(ROOT);
  } catch (error) {
    return error.message;
  }
  if (!fs.existsSync(path.join(EXTENSION_RUNNERS, 'service-worker.js'))) {
    return `@omega.js/extension has no dist at ${path.relative(ROOT, EXTENSION_DIST)} (build it with \`npm run prepare -w @omega.js/extension\`)`;
  }
  return false;
}

// Run the app's REAL gulp build in testing mode. The gulp process does not
// exit on its own after `build` finishes (open handles in the pipeline), so the
// lane waits for the pipeline's own finish marker and then stops the group.
function buildExtension() {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  const buildLog = path.join(LOG_DIR, 'build.log');
  const logStream = fs.createWriteStream(buildLog);

  const gulpBin = path.join(ROOT, 'node_modules', '.bin', 'gulp');
  const child = spawn(gulpBin, ['build'], {
    cwd: EXTENSION_APP,
    // The one environment input, named the way `omega test` names it for its
    // own children: a bare gulp boot would otherwise bake `development`.
    env: { ...process.env, OMEGA_ENVIRONMENT: 'testing' },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`extension build not finished after ${E2E_BUILD_TIMEOUT / 1000}s (log: ${buildLog})`));
    }, E2E_BUILD_TIMEOUT);

    const watch = (chunk) => {
      const text = stripAnsi(chunk.toString());
      logStream.write(text);
      if (/Finished 'build'/.test(text)) {
        clearTimeout(timer);
        resolve();
      } else if (/'build' errored/.test(text)) {
        clearTimeout(timer);
        reject(new Error(`extension build failed (log: ${buildLog})`));
      }
    };

    child.stdout.on('data', watch);
    child.stderr.on('data', watch);
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`extension build exited early (code ${code}, log: ${buildLog})`));
    });
  }).finally(() => {
    try { process.kill(-child.pid, 'SIGKILL'); } catch (e) { /* already gone */ }
  });
}

// The messenger shape syncWithBackground() sends, for a context that holds no user yet.
function askSyncAuth(page) {
  return callPage(page, () => new Promise((resolve) => {
    chrome.runtime.sendMessage({ destination: 'background', command: 'omega:syncAuth', payload: { uid: null } }, (response) => {
      resolve(chrome.runtime.lastError ? { error: chrome.runtime.lastError.message } : (response || {}));
    });
  }));
}

// One messenger-shaped message from `sender` (an extension-origin page) to
// background, through callPage raced by devkit's whileLive on the page's own CDP session:
// a page that crashes mid-command reports only Inspector.targetCrashed, and
// the evaluate would otherwise never settle.
async function askBackground(sender, command, payload) {
  const session = await sender.createCDPSession();
  const message = { destination: 'background', command, payload };
  try {
    return await whileLive(
      session,
      callPage(sender, (sent) => chrome.runtime.sendMessage(sent), message),
      () => new Error('the page crashed mid-command'),
    );
  } catch (error) {
    throw new Error(`askBackground ${command}: ${error.message}`);
  } finally {
    await session.detach().catch(() => {});
  }
}

describe('extension auth e2e (real Chrome, real extension, syncAuth to backend)', { skip: skipReason() }, () => {
  // Only a lane that runs loads the extension door, which reads the extension dist.
  // Its hooks close each case's pages and worker sessions, and Chrome at the end.
  const { extension, evaluateInWorker } = require('@omega.js/extension/test');
  const { whileWorkerLive, consoleText } = require(path.join(EXTENSION_RUNNERS, 'service-worker.js'));
  const step = steps();
  // What the steps hand on, one flow of the file.
  const state = { swConsole: [], pageConsole: [] };

  // Attach the live worker for the running case, which keeps it up while the case
  // runs. Enabling replays every line it logged since it started, so the newest
  // case's copy is its whole log until Chrome stops it.
  async function watchWorker() {
    const { worker } = await extension();
    const live = await worker();
    const lines = [];
    live.on('Runtime.consoleAPICalled', ({ type, args }) => lines.push(`[${type}] ${consoleText(args)}`));
    await whileWorkerLive(live, state.extensionId, live.send('Runtime.enable'));
    state.swConsole = lines;
    return live;
  }

  // A page for the running case, its console kept in page.log under `label`.
  async function loggedPage(label) {
    const { page } = await extension();
    const tab = await page();
    tab.on('console', (message) => state.pageConsole.push(`[${label}:${message.type()}] ${message.text()}`));
    return tab;
  }

  // An extension-origin page that boots no omega context: the manifest opened as a page.
  async function senderPage() {
    const { page } = await extension();
    const tab = await page();
    await tab.goto(`chrome-extension://${state.extensionId}/manifest.json`);
    return tab;
  }

  after(async () => {
    const { emulator, swConsole, pageConsole } = state;
    await stopPlaygroundEmulator(emulator);
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.writeFileSync(path.join(LOG_DIR, 'sw.log'), `${swConsole.join('\n')}\n`);
    fs.writeFileSync(path.join(LOG_DIR, 'page.log'), `${pageConsole.join('\n')}\n`);
  });

  test('playground emulator boots (auth, functions, hosting) and seeds its personas', { timeout: EMULATOR_CASE_TIMEOUT }, step(async (t) => {
    // --no-https: with mkcert present hosting would be fronted with TLS, and
    // Chrome would then have to trust the mkcert root for every SW fetch,
    // which this lane does not set up. Plain http keeps the wire under test.
    const { child, ports } = await startPlaygroundEmulator({ logDir: LOG_DIR, args: ['--no-https'] });
    state.emulator = child;
    state.ports = ports;
    t.diagnostic(`hosting :${ports.hosting}, auth :${ports.auth}`);
  }));

  // The build runs AFTER the boot on purpose: the bundle task bakes the
  // sibling backend's resolved ports into the snapshot's `dev.ports`, the
  // ONLY channel the extension contexts have, so a bumped stack reaches the SW.
  test('the playground extension builds as a TESTING build', { timeout: E2E_BUILD_TIMEOUT + SPAWN_TIMEOUT }, step(async (t) => {
    const { ports } = state;
    await buildExtension();

    assert.ok(fs.existsSync(path.join(PACKAGED_DIR, 'manifest.json')), `no packaged build at ${PACKAGED_DIR}`);
    // Read the file every context in the artifact loads, which is the thing
    // this lane is about, rather than a sidecar that only described it.
    const buildJsPath = path.join(PACKAGED_DIR, 'build.js');
    assert.ok(fs.existsSync(buildJsPath), `the packaged artifact carries no build.js at ${PACKAGED_DIR}`);
    const buildConfig = readBakedBuildJson(buildJsPath).config;
    state.buildConfig = buildConfig;
    assert.strictEqual(buildConfig.environment, 'testing', 'the build is a testing build');
    assert.ok(buildConfig.cloud?.config?.apiKey, 'build config carries no cloud.config: the SW cannot initialize Firebase');

    // The bake is the mechanism under test: what the SW will reach for
    // hosting (getApiUrl) and auth (background.js) must be the live stack.
    const baked = buildConfig.dev?.ports || {};
    assert.deepStrictEqual({ hosting: baked.hosting, auth: baked.auth }, { hosting: ports.hosting, auth: ports.auth }, 'the build baked the live emulator ports');
    t.diagnostic(`brand ${buildConfig.brand.url}, baked hosting :${baked.hosting}, auth :${baked.auth}`);
  }));

  test('the built extension is staged with the `tabs` permission', step((t) => {
    fs.rmSync(EXTENSION_DIR, { recursive: true, force: true });
    fs.cpSync(PACKAGED_DIR, EXTENSION_DIR, { recursive: true });

    const manifestPath = path.join(EXTENSION_DIR, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.permissions = [...new Set([...(manifest.permissions || []), 'tabs'])];
    writeJson(manifestPath, manifest);
    assert.ok(manifest.action?.default_popup, 'the built manifest declares no action.default_popup: no context to sync from');

    // `extension()` loads the staged copy the facts name. Offline by construction:
    // the brand host is the local hosting emulator, loopback is itself, everything
    // else does not resolve. The wildcard also catches the 127.0.0.1 literal, so it
    // is excluded by name.
    state.brandHost = new URL(state.buildConfig.brand.url).hostname;
    const args = [`--host-resolver-rules=MAP ${state.brandHost} 127.0.0.1,MAP localhost 127.0.0.1,EXCLUDE 127.0.0.1,MAP * ~NOTFOUND`];
    writeRunFacts(FACTS_DIR, { boot: { dir: EXTENSION_DIR, manifestPath, args } });
    t.diagnostic(path.relative(ROOT, EXTENSION_DIR));
  }));

  test('the roster\'s persona signs in with the test password and the backend mints its custom token', step(async (t) => {
    const { ports, buildConfig } = state;
    const firebaseConfig = { apiKey: buildConfig.cloud.config.apiKey, projectId: playgroundProjectId() };
    const apiBase = `http://127.0.0.1:${ports.hosting}`;
    state.signIn = await mintPersonaToken({ apiBase, authPort: ports.auth, firebaseConfig, localpart: PERSONA_LOCALPART });
    t.diagnostic(`${state.signIn.email}, uid ${state.signIn.uid}`);
  }));

  test('Chrome loads the built extension and its service worker comes up', step(async (t) => {
    const { id } = await extension();
    state.extensionId = id;
    // The live worker, not the target's handle, which a restart leaves stale.
    await watchWorker();
    t.diagnostic(`extension ${state.extensionId}`);
  }));

  // The popup is the REAL context the auth-helpers sync from: it proves the SW
  // finished booting here, and carries the sync assertions below.
  test('the popup context reaches the background SW (boot complete)', step(async (t) => {
    await watchWorker();
    const { popupUrl } = await extension();
    const popup = await loggedPage('popup');
    await popup.goto(popupUrl, { waitUntil: 'domcontentloaded' });

    // An answered syncAuth means initialize() ran to completion, including
    // the tab watcher the sign-in case below depends on.
    await t.waitFor(async () => {
      const response = await askSyncAuth(popup);
      assert.ok(response && !response.error, 'the background service worker never answered omega:syncAuth');
    }, { timeout: WORKER_ATTACH_TIMEOUT, interval: 1000 });
  }));

  test('the background SW signs itself in from the brand-site auth tab', step(async () => {
    // The REAL sign-in path: the brand site lands with ?authToken=, the SW's
    // tab watcher picks it up, signs in with signInWithCustomToken against
    // the auth emulator, and closes the tab.
    await watchWorker();
    const tab = await loggedPage('auth-tab');
    const authUrl = `http://${state.brandHost}:${state.ports.hosting}/?authToken=${state.signIn.token}`;
    // The SW closes this tab on success, which rejects the in-flight goto.
    await tab.goto(authUrl, { waitUntil: 'domcontentloaded' }).catch(() => {});
  }));

  test('syncAuth round-trips a FRESH backend token into the extension context', step(async (t) => {
    await watchWorker();
    const { popupUrl } = await extension();
    const popup = await loggedPage('popup');
    await popup.goto(popupUrl, { waitUntil: 'domcontentloaded' });

    // Everything below runs INSIDE the extension's popup context: the real
    // message the real auth-helpers send, and the uid comparison itself.
    const result = await callPage(popup, async (expectedUid) => {
      const ask = () => new Promise((resolve) => {
        chrome.runtime.sendMessage({ destination: 'background', command: 'omega:syncAuth', payload: { uid: null } }, (response) => {
          resolve(chrome.runtime.lastError ? { error: chrome.runtime.lastError.message } : (response || {}));
        });
      });

      const deadline = Date.now() + 60000;
      let last = null;
      while (Date.now() < deadline) {
        last = await ask();
        if (last.needsSync && last.customToken) {
          const claims = JSON.parse(atob(last.customToken.split('.')[1]));
          return {
            synced: true,
            backgroundUid: last.user && last.user.uid,
            tokenUid: claims.uid,
            uidMatches: last.user && last.user.uid === expectedUid && claims.uid === expectedUid,
          };
        }
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      return { synced: false, last };
    }, state.signIn.uid);

    assert.ok(result.synced, `background never handed a custom token back (last response: ${JSON.stringify(result.last)})`);
    assert.strictEqual(result.backgroundUid, state.signIn.uid, 'the background SW should be signed in as the persona');
    assert.strictEqual(result.tokenUid, state.signIn.uid, 'the token the backend minted should carry the persona uid');
    assert.ok(result.uidMatches, 'the extension context asserted the uid round trip');
    t.diagnostic(`uid ${result.tokenUid}`);
  }));

  test('a popup opened after the sign-in signs its own page in, and its bindings show it', step(async () => {
    // The page's OWN sync on load: its @omega.js/client asks background, takes
    // the relayed custom token, and the playground popup's @show bindings flip.
    await watchWorker();
    const { popupUrl } = await extension();
    const popup = await loggedPage('popup-after');
    await popup.goto(popupUrl, { waitUntil: 'domcontentloaded' });

    await popup.waitForFunction(() => {
      const signedIn = document.getElementById('popup-signed-in');
      const signedOut = document.getElementById('popup-signed-out');
      return Boolean(signedIn && signedOut && !signedIn.hidden && signedOut.hidden);
    }, { timeout: 60000 }).catch(() => {
      throw new Error('the popup never rendered its signed-in state from the background relay');
    });
  }));

  // The restart proof runs from an extension-origin document that boots no omega
  // context (the manifest opened as a page) and holds no port, so no syncAuth can
  // push an account into a restarted worker: it answers from its own session.
  // Each case's pages close when it ends, so no popup is open by now.
  test('the signed-in worker saves a note and counts it', step(async (t) => {
    await watchWorker();
    const sender = await senderPage();

    // Background's own sign-in landed its account, no page needed; retry until it has
    await t.waitFor(async () => {
      const created = await askBackground(sender, 'notes:create', { text: 'restart proof' });
      assert.ok(created?.ok, `background never saved the note (last answer: ${JSON.stringify(created)})`);
    }, { timeout: WORKER_ATTACH_TIMEOUT, interval: 1000 });

    const counted = await askBackground(sender, 'notes:count');
    assert.strictEqual(counted?.ok, true, `notes:count should answer ok (got ${JSON.stringify(counted)})`);
    assert.ok(counted.count >= 1, `the signed-in count should include the saved note (got ${counted.count})`);
    state.signedInCount = counted.count;
    t.diagnostic(`count ${state.signedInCount}`);
  }));

  test('a restarted worker answers the signed-in notes:count with no page context open', step(async (t) => {
    await watchWorker();
    const sender = await senderPage();
    // Chrome's own word that the worker stopped: the target list may keep its entry
    const control = await sender.createCDPSession();
    let stopped = false;
    control.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
      if (versions.some((version) => version.scriptURL.startsWith(`chrome-extension://${state.extensionId}/`) && version.runningStatus === 'stopped')) {
        stopped = true;
      }
    });
    await control.send('ServiceWorker.enable');
    await control.send('ServiceWorker.stopAllWorkers');
    await t.waitFor(() => assert.ok(stopped, 'the background service worker never reported stopped'), { timeout: 15000 });
    await control.detach().catch(() => {});

    // The message wakes a fresh worker, which restores its session before
    // answering. A restarted worker can pause on start under the debugger,
    // so attaching it live releases that pause.
    let counted;
    askBackground(sender, 'notes:count').then((answer) => { counted = answer; }, (error) => { counted = { error: error.message }; });
    const { worker } = await extension();
    const live = await worker();
    await live.detach().catch(() => {});
    await t.waitFor(() => assert.ok(counted, 'the restarted worker never answered notes:count'), { timeout: 60000 });

    assert.deepStrictEqual(counted, { ok: true, count: state.signedInCount }, 'the restarted worker should count the signed-in notes');
    t.diagnostic(`count ${counted.count} after the restart`);
  }));

  // Last on purpose: the crash can take the extension's renderer with it.
  test('askBackground fails at once when its page crashes mid-command', step(async () => {
    // Background holds `e2e:hold` open forever and logs its arrival, so the
    // crash lands while the ask is surely in flight
    const { worker } = await extension();
    const live = await worker();
    await live.send('Runtime.enable');
    const held = new Promise((resolve) => live.on('Runtime.consoleAPICalled', ({ args }) => {
      if (args[0]?.value === 'e2e:held') resolve();
    }));
    await evaluateInWorker(live, state.extensionId, `chrome.runtime.onMessage.addListener((message) => {
      if (message.command !== 'e2e:hold') return undefined;
      console.log('e2e:held');
      return true;
    })`);

    const sender = await senderPage();
    const asked = askBackground(sender, 'e2e:hold').then(() => 'answered', (error) => error.message);
    await held;

    const control = await sender.createCDPSession();
    control.send('Page.crash').catch(() => {});
    assert.strictEqual(await asked, 'askBackground e2e:hold: the page crashed mid-command');
  }));
});
