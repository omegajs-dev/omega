/**
 * The harness app of one `main` or `renderer` inApp call: runners/electron.js
 * spawns Electron on this directory with OMEGA_TEST_SPEC naming the call. It boots
 * the real main-process `omega`, runs the call's cases and writes one kit event
 * line per case on stdout. `main` loads the suite file here, its call taking
 * the real `fn`; `renderer` runs the payload in a hidden window on the harness
 * page. A fatal goes to stderr and exits 1.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { registerHooks } = require('node:module');
const { pathToFileURL } = require('node:url');
const jetpack = require('fs-jetpack');
const { app, BrowserWindow, ipcMain } = require('electron');
const { IN_APP_GLOBAL, appDoorSource } = require('../app-door.js');
const { runInWindow } = require('./window-run.js');
const { containOpenExternal } = require('./contain-open-external.js');
const { endRun } = require('../../utils/end-run.js');
const { handedValues } = require('@omega.js/devkit/test/handed');

containOpenExternal();

// macOS: flip the accessory policy at require time. A launching regular-policy app steals
// the keyboard focus even with no window focused, and the instance is only initialized
// after whenReady, which is too late. runners/electron.js spawns this process with
// OMEGA_ENVIRONMENT=testing, so the predicate needs no instance.
if (process.platform === 'darwin' && require('../../utils/test-stealth.js')()) {
  app.dock.hide();
}

// A loopback CDP port for suites that drive the harness (playwright connectOverCDP).
// Chromium writes it to DevToolsActivePort in the userData dir CURRENT at startup,
// captured here since omega.initialize() re-paths userData; bootOmega() publishes
// it as process.env.OMEGA_CDP_PORT.
if (!app.commandLine.hasSwitch('remote-debugging-port')) {
  app.commandLine.appendSwitch('remote-debugging-port', '0');
}
const devtoolsPortDir = app.getPath('userData');

// A brand's own `second-instance` listener, registered before the framework module loads,
// as a brand's main.js registers it: test/main/links/deep-link.test.js reads the order it ran in.
global.__omegaTestSecondInstanceOrder = [];
app.on('second-instance', () => { global.__omegaTestSecondInstanceOrder.push('brand'); });

async function bootOmega() {
  // Publish the harness's own DevTools port for suites. It OVERWRITES an inherited
  // OMEGA_CDP_PORT, which points at the developer's dev app. A short best-effort poll:
  // Chromium normally writes the file well before whenReady resolves.
  for (let i = 0; i < 20; i += 1) {
    try {
      const port = Number(fs.readFileSync(path.join(devtoolsPortDir, 'DevToolsActivePort'), 'utf8').split('\n')[0]);
      if (port > 0) {
        process.env.OMEGA_CDP_PORT = String(port);
        break;
      }
    } catch (_e) { /* not written yet */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  // The ONE main-process instance, the same object a consumer's main.js requires
  const omega = require('../../main.js');

  // Test mode: load default config from @omega.js/desktop defaults (since the harness CWD won't have
  // one), resolved for the desktop target via @omega.js/config, and skip window creation
  // so we don't pop a UI during tests.
  const JSON5 = require('json5');
  const { loadConfig } = require('@omega.js/config');
  const defaultConfig = loadConfig(path.join(__dirname, '..', '..', 'defaults'), 'desktop', { record: false }).config;

  await omega.initialize(defaultConfig, { skipWindowCreation: true });

  // window-manager quits on `window-all-closed` (win/linux): a suite closing its last
  // window must not end the run. The harness ends the run itself, with endRun.
  app.removeAllListeners('window-all-closed');

  // Consumer-scheme containment: the consumer's main.js never runs here, so `<brand.id>://`
  // has no handler, and Chromium hands an unhandled scheme to the OS, which would LAUNCH an
  // installed copy of the app mid-run. So the brand scheme gets a stub handler, and every
  // session is denied 'openExternal'.
  try {
    const { session, protocol } = require('electron');

    const denyOpenExternal = (ses) => {
      ses.setPermissionRequestHandler((_wc, permission, callback) => {
        callback(permission !== 'openExternal');
      });
    };
    denyOpenExternal(session.defaultSession);
    app.on('session-created', denyOpenExternal);

    // Raw JSON5 read is fine here — `brand` is a shared section, top-level in the raw file.
    const consumerConfigPath = path.join(process.cwd(), 'config', 'omega.json5');
    if (fs.existsSync(consumerConfigPath)) {
      const brandId = (JSON5.parse(fs.readFileSync(consumerConfigPath, 'utf8')).brand || {}).id;
      if (brandId && !protocol.isProtocolHandled(brandId)) {
        protocol.handle(brandId, () => new Response('<!doctype html><html><body></body></html>', {
          headers: { 'Content-Type': 'text/html' },
        }));
      }
    }
  } catch (e) {
    console.log(`test harness: consumer-scheme containment failed — ${e.message}`);
  }

  return omega;
}

// One kit event line on stdout, for the driver to read back.
function writeLine(line) {
  process.stdout.write(`${line}\n`);
}

// The suite file loads whole here: its door (app-door.js) hands call number `spec.call` its real `fn`.
async function runMainFile(spec, omega) {
  const runInApp = vm.runInThisContext(spec.engine, { filename: 'in-app-engine.js' });
  // A new empty folder at each call, in the spec's own, which runners/electron.js removes when the call ends.
  const scratchDir = () => fs.mkdtempSync(path.join(path.dirname(process.env.OMEGA_TEST_SPEC), 'scratch-'));
  let started = null;
  global[IN_APP_GLOBAL] = {
    call: spec.call,
    start: (fn) => { started = runInApp(fn, handedValues({ omega, scratchDir }, spec.helpers), writeLine); },
  };
  // The door the suite imports or requires answers the app's words, never the kit's.
  const door = pathToFileURL(require.resolve('../index.mjs')).href;
  registerHooks({
    load: (url, context, nextLoad) => (url === door
      ? { format: 'module', source: appDoorSource(spec.words), shortCircuit: true }
      : nextLoad(url, context)),
  });
  // import() loads a CommonJS suite and an ES one alike.
  await import(pathToFileURL(spec.file).href);
  if (!started) throw new Error(`${spec.file} made no inApp call number ${spec.call} when it loaded in the app`);
  await started;
}

// The payload runs in a hidden window on the harness page, once its preload built the renderer instance.
async function runRendererPayload(spec, omega) {
  const harnessDir = __dirname;
  // Tell the renderer-preload (running in the BrowserWindow's preload) where to
  // require() the renderer instance from. We resolve by absolute path because the
  // preload runs with the renderer's module resolution scope, not main's.
  process.env.OMEGA_TEST_RENDERER_PATH = path.resolve(__dirname, '..', '..', 'renderer.js');

  // Register test-only IPC channels so renderer-layer tests can verify round-trip
  // behavior end-to-end (renderer.invoke → main handler → response). Idempotent:
  // unregister first in case a previous renderer suite registered the same channel.
  try { ipcMain.removeHandler('desktop:__test:echo'); } catch (_) { /* ignore */ }
  ipcMain.handle('desktop:__test:echo', (_evt, payload) => ({ echoed: payload, ts: Date.now() }));
  // Forwarded log capture — renderer logger.log(...) sends 'desktop:log:forward'; we
  // accumulate the most recent payload so the renderer test can verify it landed.
  global.__omegaTestLastForwardedLog = null;
  ipcMain.removeAllListeners('desktop:__test:forwarded-log-tap');
  ipcMain.on('desktop:log:forward', (_evt, payload) => {
    global.__omegaTestLastForwardedLog = payload;
  });
  // Test-only handler the renderer can call to read back the most recently
  // forwarded log payload. Returns null if none yet.
  try { ipcMain.removeHandler('desktop:__test:read-last-log'); } catch (_) { /* ignore */ }
  ipcMain.handle('desktop:__test:read-last-log', () => global.__omegaTestLastForwardedLog);
  // A real crash of the asking page, so a suite can see a lost renderer end its run.
  try { ipcMain.removeHandler('desktop:__test:crash-renderer'); } catch (_) { /* ignore */ }
  ipcMain.handle('desktop:__test:crash-renderer', (evt) => { evt.sender.forcefullyCrashRenderer(); });
  // Analytics sender tap, so a renderer suite can read back what main's ONE sender was
  // handed. The POST is replaced by a recorder BEFORE the sender gets harness credentials,
  // because a test run must never reach a real GA property. The recorder builds the WIRE
  // payload with the transport's own `core.buildPayload`; everything above it is real.
  const analyticsCore = require('@omega.js/analytics/core');
  global.__omegaTestAnalyticsSends = [];
  omega.analytics.shutdown();
  omega.analytics._send = (descriptor) => {
    global.__omegaTestAnalyticsSends.push({
      provider: descriptor.provider,
      name:     descriptor.name,
      payload:  descriptor.payload,
      body:     analyticsCore.buildPayload({
        clientId:       omega.analytics._clientId,
        userId:         omega.analytics._userId,
        userProperties: omega.analytics._userProperties,
        eventName:      descriptor.name,
        params:         descriptor.payload,
      }),
    });
    return true;
  };
  process.env.GOOGLE_ANALYTICS_SECRET = 'harness-secret';
  omega.config.analytics = { providers: { google: { id: 'G-HARNESS1' } } };
  omega.analytics.initialize(omega);
  try { ipcMain.removeHandler('desktop:__test:read-analytics-sends'); } catch (_) { /* ignore */ }
  ipcMain.handle('desktop:__test:read-analytics-sends', () => global.__omegaTestAnalyticsSends);
  const win = new BrowserWindow({
    show:           false,
    width:          800,
    height:         600,
    webPreferences: {
      preload:           path.join(harnessDir, 'renderer-preload.js'),
      contextIsolation:  true,
      nodeIntegration:   false,
      sandbox:           false,
    },
  });

  // The harness page is this app's own page, and main knows one by the `dist` of the app's
  // root: from here on that root is the framework, whose `dist` holds the harness.
  app.setAppPath(path.join(harnessDir, '..', '..', '..'));

  try {
    const ready = new Promise((resolve) => { ipcMain.once('__omegaTest:ready', resolve); });
    await win.loadFile(path.join(harnessDir, 'renderer.html'));
    await ready;
    await runInWindow(win.webContents, spec, writeLine);
  } finally {
    win.destroy();
  }
}

app.whenReady()
  .then(async () => {
    const spec = jetpack.read(process.env.OMEGA_TEST_SPEC, 'json');
    const omega = await bootOmega();
    if (spec.layer === 'main') await runMainFile(spec, omega);
    else await runRendererPayload(spec, omega);
    return 0;
  })
  .catch((e) => {
    process.stderr.write(`${e.stack || e}\n`);
    return 1;
  })
  .then(endRun);
