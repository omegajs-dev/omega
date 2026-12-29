/**
 * Root e2e: the extension sign-in in a REAL Chrome.
 * The emulator and the site boot, then the playground extension builds as a TESTING build
 * (after the boot, so the live ports and the local site are baked in). A page of that site with
 * a token nobody asked for signs nobody in. The popup presses "Sign in", and this lane's own
 * persona (scripts/roster-persona.js) presses "Allow" in the tab that opened: that alone
 * signs the background SW in, `omega:syncAuth` gets a FRESH token for the uid, and a popup
 * opened afterwards renders signed in. Then Chrome stops the worker, and a `notes:count`
 * from a document with no omega context wakes it signed in. Last, a page that crashes
 * mid-ask fails the ask at once. Offline. CI, OMEGA_SKIP_E2E=1 or no Chrome skips.
 */
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const {
  describe, test, after, steps, applyEnv, mkTmp, suiteTimeout, SPAWN_TIMEOUT,
} = require('@omega.js/devkit/test');
const { writeJson } = require('@omega.js/devkit/write-json');
const { stopChild } = require('@omega.js/devkit/test/boot-child');
const { writeRunFacts, RUN_FACTS_ENV } = require('@omega.js/devkit/test/run-facts');

const { startPlaygroundEmulator, stopPlaygroundEmulator, playgroundProjectId, EMULATOR_CASE_TIMEOUT } = require('./_emulator');
const { startPlaygroundWebsite, signInToQuestion, unaskedToken, press, WEBSITE_CASE_TIMEOUT } = require('./_website');
const { fetchRosterPersona, signInPersona } = require('../../scripts/roster-persona');
const { e2eSkipReason, E2E_BUILD_TIMEOUT, E2E_CASE_TIMEOUT } = require('@omega.js/devkit/test/e2e-harness');

// A cold emulator, site and gulp build can pass the kit's 10 minutes for a file.
suiteTimeout(1_200_000);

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
const { chromeMissing } = require('@omega.js/devkit/test/browser');
const { OFFLINE_ARGS } = require('@omega.js/devkit/test/offline-args');

// This lane's own seeded persona, never shared with another suite
const PERSONA_LOCALPART = '_test.extension-auth-e2e';

// The run's facts, which `extension()` reads: none staged until the staging step says where.
const FACTS_DIR = mkTmp('extension-auth-e2e-');
applyEnv({ [RUN_FACTS_ENV]: writeRunFacts(FACTS_DIR, { boot: { error: 'the extension was not staged' } }) });

const WORKER_ATTACH_TIMEOUT = 30000;

const stripAnsi = (text) => text.replace(/\x1B\[[0-9;]*m/g, '');

/**
 * Why this lane cannot run here, or false: the root e2e skip rule, puppeteer
 * and a Chrome, then the extension dist `extension()` reads.
 * @returns {string|false}
 */
function skipReason() {
  const skipped = e2eSkipReason(process.env) || chromeMissing(ROOT);
  if (skipped) return skipped;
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
    // The one environment input and the test ports, named the way `omega test` names them for its
    // own children: a bare gulp boot would otherwise bake `development` and the ports of `npm start`.
    env: { ...process.env, OMEGA_ENVIRONMENT: 'testing', OMEGA_TEST_PORTS: 'true' },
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

  // Keep a tab's console in page.log under `label`.
  function logged(tab, label) {
    tab.on('console', (message) => state.pageConsole.push(`[${label}:${message.type()}] ${message.text()}`));
    return tab;
  }

  // A page for the running case, its console kept.
  async function loggedPage(label) {
    const { page } = await extension();
    return logged(await page(), label);
  }

  // An extension-origin page that boots no omega context: the manifest opened as a page.
  async function senderPage() {
    const { page } = await extension();
    const tab = await page();
    await tab.goto(`chrome-extension://${state.extensionId}/manifest.json`);
    return tab;
  }

  after(async () => {
    const { emulator, website, swConsole, pageConsole } = state;
    await stopChild(website?.child);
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

  test('the playground website serves through the real `omega dev`', { timeout: WEBSITE_CASE_TIMEOUT }, step(async (t) => {
    state.website = await startPlaygroundWebsite({ logDir: LOG_DIR });
    t.diagnostic(state.website.siteUrl);
  }));

  // The build runs AFTER the boot on purpose: the bundle task bakes the sibling
  // backend's resolved ports and the website's origin into the snapshot's `dev`, the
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
    // The site a local run opens and hears of (getWebsiteUrl), never the live brand.url
    assert.strictEqual(buildConfig.dev.origin, state.website.siteUrl, 'the build baked the live website\'s origin');
    t.diagnostic(`site ${buildConfig.dev.origin}, baked hosting :${baked.hosting}, auth :${baked.auth}`);
  }));

  test('the built extension is staged with the `tabs` permission', step((t) => {
    fs.rmSync(EXTENSION_DIR, { recursive: true, force: true });
    fs.cpSync(PACKAGED_DIR, EXTENSION_DIR, { recursive: true });

    const manifestPath = path.join(EXTENSION_DIR, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.permissions = [...new Set([...(manifest.permissions || []), 'tabs'])];
    writeJson(manifestPath, manifest);
    assert.ok(manifest.action?.default_popup, 'the built manifest declares no action.default_popup: no context to sync from');

    // `extension()` loads the staged copy the facts name. Offline by construction: nothing
    // but this machine resolves, so an extension that opened `brand.url` would find no page.
    writeRunFacts(FACTS_DIR, { boot: { dir: EXTENSION_DIR, manifestPath, args: OFFLINE_ARGS } });
    t.diagnostic(path.relative(ROOT, EXTENSION_DIR));
  }));

  test('the roster offers the persona, which signs in with the test password', step(async (t) => {
    const { ports, buildConfig } = state;
    const lane = { apiBase: `http://127.0.0.1:${ports.hosting}`, localpart: PERSONA_LOCALPART };
    const firebaseConfig = { apiKey: buildConfig.cloud.config.apiKey, projectId: playgroundProjectId() };
    state.persona = await fetchRosterPersona(lane);
    const user = await signInPersona({ ...lane, authPort: ports.auth, firebaseConfig });
    state.uid = user.uid;
    state.unasked = await unaskedToken(lane.apiBase, user);
    t.diagnostic(`${state.persona.email}, uid ${state.uid}`);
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

    // An answered syncAuth means initialize() ran to completion, so the
    // worker the sign-in case below depends on is ready for a link.
    await t.waitFor(async () => {
      const response = await askSyncAuth(popup);
      assert.ok(response && !response.error, 'the background service worker never answered omega:syncAuth');
    }, { timeout: WORKER_ATTACH_TIMEOUT, interval: 1000 });
  }));

  // The token is a real one that Firebase would take. The page is served here: the site's own
  // /token takes a token that is left on it off its address before background could read it.
  test('a page of the local website with a token nobody asked for signs nobody in, and its tab stays', step(async (t) => {
    await watchWorker();
    const sender = await senderPage();
    const tab = await loggedPage('unasked-tab');
    await tab.setBypassServiceWorker(true);
    await tab.setRequestInterception(true);
    tab.on('request', (request) => (request.isNavigationRequest()
      ? request.respond({ status: 200, contentType: 'text/html', body: '<!doctype html>' })
      : request.abort()));

    const place = new URL('/token', state.website.siteUrl).href;
    await tab.goto(`${place}?authToken=${state.unasked}`);
    await t.waitFor(() => assert.ok(state.swConsole.some((line) => line.includes(place)), 'background never took the page in'), { timeout: SPAWN_TIMEOUT });

    const asked = await askBackground(sender, 'omega:syncAuth', { uid: null });
    assert.ok(!asked.needsSync, `background is signed in by a token nobody asked for (it says ${JSON.stringify(asked)})`);
    assert.strictEqual(tab.isClosed(), false);
  }));

  test('the popup\'s "Sign in" opens the local website, and background signs itself in once the person presses "Allow" there, and not before', { timeout: E2E_CASE_TIMEOUT }, step(async (t) => {
    await watchWorker();
    const { popupUrl } = await extension();
    const popup = await loggedPage('popup');
    await popup.goto(popupUrl, { waitUntil: 'domcontentloaded' });
    await popup.waitForSelector('#popup-signed-out .omega-signin', { visible: true, timeout: SPAWN_TIMEOUT });

    // The button shows a moment before the page listens to it, so one with no tab is pressed again
    const signInTab = () => popup.browser().targets().find((target) => target.type() === 'page' && target.url().startsWith(`${state.website.siteUrl}/signin?`));
    await t.waitFor(async () => {
      if (!signInTab()) await press(popup, '#popup-signed-out .omega-signin');
      assert.ok(signInTab(), 'the button opened no page of the website');
    }, { timeout: SPAWN_TIMEOUT, interval: 1000 });
    const tab = logged(await signInTab().page(), 'auth-tab');
    // The browser closes a popup as the tab opens, and a page behind another runs no wait
    await popup.close();
    const sender = await senderPage();
    await tab.bringToFront();
    await signInToQuestion(tab, state.persona);

    const asked = await askBackground(sender, 'omega:syncAuth', { uid: null });
    assert.ok(!asked.needsSync, `background is signed in before the answer (it says ${JSON.stringify(asked)})`);

    // Background reads the token off the tab's address, signs in against the auth
    // emulator and closes the tab, which can reject the press still in flight.
    await press(tab, '#token-allow').catch(() => {});
    await t.waitFor(() => assert.ok(tab.isClosed(), 'background never closed the tab'), { timeout: SPAWN_TIMEOUT });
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
    }, state.uid);

    assert.ok(result.synced, `background never handed a custom token back (last response: ${JSON.stringify(result.last)})`);
    assert.strictEqual(result.backgroundUid, state.uid, 'the background SW should be signed in as the persona');
    assert.strictEqual(result.tokenUid, state.uid, 'the token the backend minted should carry the persona uid');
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
