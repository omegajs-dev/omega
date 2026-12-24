/**
 * The `main` and `renderer` drives: each inApp call launches its own Electron on
 * the harness directory (harness/main-entry.js) with a spec file naming the call,
 * in the run's project root (the facts' `projectRoot`). `main` names the suite
 * file, the call's number, the engine text and the door's words, since the whole
 * file loads in the app; `renderer` sends the payload, which runs in a hidden
 * window. Both name the helpers the call is handed. `driveCall` is the launch
 * every desktop layer drives.
 */

const path = require('path');
const { makeTempDir } = require('@omega.js/devkit/temp-dir');
const { appPayload, appEngine, skipEvery } = require('@omega.js/devkit/test/in-app');
const { readRunFacts } = require('@omega.js/devkit/test/run-facts');
const {
  NO_ELECTRON_REASON, resolveElectron, testProfile, appEnv, driveApp, idleBudget, runtimeLogHint,
} = require('./app-child.js');

const HARNESS_DIR = path.join(__dirname, '..', 'harness');

/**
 * One inApp call's launch: every case skipped with `skip` when it is set, else
 * `spec` written to a scratch `spec.json`, one app launched in `cwd` with the
 * file's path at `specVar` in its env, under the idle budget, and the scratch
 * folder removed however the launch ends.
 * @param {{skip?: string, label: string, bin: string, entry: string, cwd: string, spec: object, specVar: string, env: object, cases: object[], onLine: Function}} call
 * @returns {Promise<void>}
 */
async function driveCall({ skip, label, bin, entry, cwd, spec, specVar, env, cases, onLine }) {
  if (skip) {
    skipEvery(cases, onLine, skip);
    return;
  }

  const scratch = makeTempDir(`omega-desktop-${label}-`);
  const specFile = scratch.path('spec.json');
  scratch.write(specFile, spec);
  try {
    await driveApp({
      bin,
      entry,
      cwd,
      env: appEnv({ ...env, [specVar]: specFile }),
      onLine,
      label,
      cases,
      idleMs: idleBudget(cases),
      hint: runtimeLogHint(cwd),
      profile: testProfile(cwd),
    });
  } finally {
    scratch.remove();
  }
}

/**
 * The drive of one harness layer.
 * @param {'main'|'renderer'} layer - The layer it drives.
 * @returns {Function} `drive({ source, file, call, helpers, cases, onLine })`, as devkit's createInApp calls it.
 */
function harnessDrive(layer) {
  return function drive({ source, file, call, helpers, cases, onLine }) {
    const { projectRoot } = readRunFacts();
    const bin = resolveElectron(projectRoot);
    return driveCall({
      skip: bin ? null : NO_ELECTRON_REASON,
      label: layer,
      bin,
      entry: HARNESS_DIR,
      cwd: projectRoot,
      // The door is required here, at the drive, since it loads this file itself.
      spec: layer === 'main'
        ? { layer, file, call, helpers, engine: appEngine(), words: Object.keys(require('../index.mjs')) }
        : { layer, helpers, payload: appPayload(source) },
      specVar: 'OMEGA_TEST_SPEC',
      env: { ELECTRON_NO_ATTACH_CONSOLE: '1', NODE_OPTIONS: '' },
      cases,
      onLine,
    });
  };
}

module.exports = { harnessDrive, driveCall };
