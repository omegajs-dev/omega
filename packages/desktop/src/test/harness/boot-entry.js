/**
 * The boot harness: @omega.js/desktop's main.js requires it (utils/boot-harness.js)
 * once omega.initialize() resolves under OMEGA_TEST_BOOT=1. It reads the inApp call
 * at OMEGA_TEST_BOOT_SPEC and runs its payload against the live app: in this main
 * process, or with `view` in a real window of that built view, handed the helpers
 * the spec names (`omega`, the run's roots and Node's `require`; `page`). Each case writes one kit event
 * line on stdout, then the app exits; a fatal goes to stderr and exits 1.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const jetpack = require('fs-jetpack');
const { runInWindow } = require('./window-run.js');
const { containOpenExternal } = require('./contain-open-external.js');
const { endRun } = require('../../utils/end-run.js');
const { handedValues } = require('@omega.js/devkit/test/handed');

containOpenExternal();

// One kit event line on stdout, for the boot driver to read back.
function writeLine(line) {
  process.stdout.write(`${line}\n`);
}

async function run(omega) {
  const { app } = require('electron');
  let code = 0;
  try {
    // The consumer's initialize().then() opens its windows asynchronously: give the main
    // window up to 3s. A hidden or tray-only app never opens one, and its suites allow for that.
    await waitForMainWindow(omega, 3000);

    // window-manager quits on `window-all-closed` (win/linux): a case closing the last
    // window must not end the run. The harness ends the run itself, with endRun.
    app.removeAllListeners('window-all-closed');

    const spec = jetpack.read(process.env.OMEGA_TEST_BOOT_SPEC, 'json');
    if (spec.view) {
      await runInView(spec, omega);
    } else {
      const start = vm.runInThisContext(spec.payload, { filename: 'in-app-payload.js' });
      await start(handedValues({
        omega,
        projectRoot: spec.projectRoot,
        appRoot: spec.appRoot,
        frameworkDistRoot: spec.frameworkDistRoot,
        distSnapshotBefore: spec.distSnapshotBefore,
        require,
      }, spec.helpers), writeLine);
    }
  } catch (e) {
    process.stderr.write(`boot harness: ${e.stack || e}\n`);
    code = 1;
  }
  await endRun(code);
}

// The payload in a real window from the app's own window manager, so the page loads the
// way production loads it: this project's built preload, IPC handlers and config.
async function runInView(spec, omega) {
  // Chromium commits an error page AT a missing file's URL, so check the built file first.
  const htmlPath = path.join(spec.appRoot, 'dist', 'views', spec.view, 'index.html');
  if (!fs.existsSync(htmlPath)) throw new Error(`view "${spec.view}" did not load (expected ${htmlPath})`);

  const win = await omega.windows.create('omega-test-view', {
    view:          spec.view,
    show:          false,
    persistBounds: false,
  });
  try {
    // createNamed LOGS a load failure rather than throwing, so check the page it landed on.
    const loaded = Boolean(win)
      && !win.isDestroyed()
      && win.webContents.getURL().includes(`/dist/views/${spec.view}/`);
    if (!loaded) throw new Error(`view "${spec.view}" did not load (expected <appRoot>/dist/views/${spec.view}/index.html)`);
    await runInWindow(win.webContents, spec, writeLine);
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
  }
}

// Poll for the main window for up to `timeoutMs`. Resolves when it shows up, or after
// the timeout (no error: agent/hidden apps never create one and that's fine).
async function waitForMainWindow(omega, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (omega.windows.get('main')) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

module.exports = { run };
