/**
 * The `boot` drive: each inApp call boots the app the verb built for this run
 * (the facts' `boot` entry, runners/boot-app.js) with harness/boot-entry.js, which
 * runs the payload in the app's main process, or with `view` in that view's window.
 */

const path = require('path');
const { appPayload } = require('@omega.js/devkit/test/in-app');
const { readRunFacts } = require('@omega.js/devkit/test/run-facts');
const { driveCall } = require('./electron.js');

// The harness the booted app hands its instance to, from this framework's dist/.
const BOOT_ENTRY = path.join(__dirname, '..', 'harness', 'boot-entry.js');

/**
 * Boot the built app on one inApp call, as devkit's createInApp calls it.
 * @param {{source: string, options: {view?: string}, helpers: Array<string>, cases: object[], onLine: Function}} call - The call.
 * @returns {Promise<void>}
 * @throws {Error} When the run's build of the app failed.
 */
function bootDrive({ source, options, helpers, cases, onLine }) {
  const { boot } = readRunFacts();
  if (boot.error) throw new Error(boot.error);
  // The staged root is the app; main.js loads the harness on OMEGA_TEST_BOOT (utils/boot-harness.js).
  return driveCall({
    skip: boot.skip,
    label: 'boot',
    bin: boot.bin,
    entry: boot.appRoot,
    cwd: boot.projectRoot,
    spec: {
      payload: appPayload(source),
      helpers,
      view: options.view || null,
      projectRoot: boot.projectRoot,
      appRoot: boot.appRoot,
      frameworkDistRoot: boot.frameworkDistRoot,
      distSnapshotBefore: boot.distSnapshotBefore,
    },
    specVar: 'OMEGA_TEST_BOOT_SPEC',
    env: {
      OMEGA_TEST_HEADLESS: '1',
      NODE_ENV: process.env.NODE_ENV || 'test',
      OMEGA_TEST_BOOT: '1',
      OMEGA_TEST_BOOT_HARNESS: BOOT_ENTRY,
    },
    cases,
    onLine,
  });
}

module.exports = { bootDrive };
