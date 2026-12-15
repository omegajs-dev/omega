// boot-harness: hands the booted main-process instance to the boot layer's harness.
// The boot drive sets OMEGA_TEST_BOOT=1, OMEGA_TEST_BOOT_HARNESS=<absolute path> and
// OMEGA_TEST_BOOT_SPEC=<path>; the harness writes one kit event line per case on
// stdout (read by src/test/runners/app-child.js), then ends the app.
// The harness path is a runtime env value, never a static require: this file is bundled
// into the consumer's bundle, where a static require would inline test code or vanish.

const { endRun } = require('./end-run.js');

/**
 * Start the boot harness against `omega` when this process is a boot test run.
 * @param {object} omega - the initialized main-process instance.
 */
function startBootHarness(omega) {
  // Only a boot test run carries the flag; every other boot returns here
  if (process.env.OMEGA_TEST_BOOT !== '1') {
    return;
  }

  global.__omega_instance = omega;
  const harnessPath = process.env.OMEGA_TEST_BOOT_HARNESS;

  if (!harnessPath) {
    fail('OMEGA_TEST_BOOT=1 but OMEGA_TEST_BOOT_HARNESS not set');
    return;
  }

  // setImmediate lets the consumer's `omega.initialize().then(...)` callback run first: it
  // is what creates the windows, and run synchronously `omega.windows.get('main')` would
  // still be null.
  setImmediate(() => {
    try {
      // A variable specifier, so the bundler leaves the call alone and it
      // resolves at RUNTIME against the path the runner set (see above).
      const harness = require(harnessPath);
      harness.run(omega);
    } catch (e) {
      fail(`boot harness failed to load: ${e.message}`);
    }
  });
}

// A harness that cannot start is a fatal on stderr; the runner fails the cases it never reported
function fail(message) {
  process.stderr.write(`${message}\n`);
  endRun(1);
}

module.exports = startBootHarness;
