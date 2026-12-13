/**
 * Test: the backend's two log lanes, which must not be confused.
 * `attachVerbLog(verb)` tees THIS process to `<targetRoot>/logs/<verb>.log`, the
 * lane every framework's dev/build/test writes. `getLogsPath()` is `dist/`, where
 * the firebase CHILD processes' output lands beside firebase-tools' own
 * *-debug.log files; `sweepStaleLogs()` clears our files there at every verb
 * start and leaves firebase-tools' debug logs alone. Real files in a temp root.
 *
 * Run (from packages/backend): npm test -- test/commands/verb-logs.test.js
 */
const fs = require('fs');
const path = require('path');
const jetpack = require('fs-jetpack');

const BaseCommand = require('../../dist/cli/commands/base-command.js');
const attachLogFile = require('../../dist/cli/utils/attach-log-file.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/backend/test');
const { withoutCI } = require('../../dist/vendor/devkit/test/without-ci.js');

// A command bound to a throwaway target root — BaseCommand reads its paths off main.
function commandInTempApp() {
  const root = mkTmp('omega-backend-verb-logs-');
  return { root, command: new BaseCommand({ firebaseProjectPath: root, argv: {}, options: {} }) };
}

describe('log lanes — the verb tee at the target root, the sweep in dist/', () => {
  test('attach-verb-log-tees-this-process-to-target-root-logs', async () => {
    const { root, command } = commandInTempApp();

    // The tee deliberately skips under a runner; this asserts what it does when it does not.
    const logPath = withoutCI(() => {
      const restoreTee = attachLogFile.mark();
      const resolved = command.attachVerbLog('test');
      console.log('\x1B[33mverb log line\x1B[0m');
      restoreTee();
      return resolved;
    });

    assert.strictEqual(logPath, path.join(root, 'logs', 'test.log'), 'the verb log lives at <targetRoot>/logs/');

    const contents = fs.readFileSync(logPath, 'utf8');
    assert.ok(contents.includes('verb log line'), 'the run lands in the file');
    assert.strictEqual(contents.includes('\x1B['), false, 'the file is ANSI-free');

    jetpack.remove(root);
  });

  test('verb-log-and-child-log-are-different-files', async () => {
    const { root, command } = commandInTempApp();

    // dist/dev.log is the firebase child's; logs/dev.log is ours. Confusing
    // them would have one truncate the other on every boot.
    assert.strictEqual(command.getLogsPath('dev.log'), path.join(root, 'dist', 'dev.log'));
    assert.notStrictEqual(command.getLogsPath('dev.log'), path.join(root, 'logs', 'dev.log'));

    jetpack.remove(root);
  });

  test('sweep-clears-our-stale-logs-and-sentinels-but-not-firebase-debug-logs', async () => {
    const { root, command } = commandInTempApp();

    const ours = ['dev.log', 'deploy.log', 'emulator.log', 'production.log'];
    const theirs = ['firestore-debug.log', 'firebase-debug.log', 'ui-debug.log'];
    for (const name of [...ours, ...theirs]) {
      jetpack.write(command.getLogsPath(name), 'stale line from the previous run\n');
    }
    for (const name of ['dev.log.reset', 'emulator.log.reset']) {
      jetpack.write(command.getTempPath(name), '');
    }

    command.sweepStaleLogs();

    for (const name of ours) {
      assert.strictEqual(jetpack.exists(command.getLogsPath(name)), false, `${name} must be swept`);
    }
    for (const name of theirs) {
      assert.strictEqual(jetpack.exists(command.getLogsPath(name)), 'file', `${name} is firebase-tools', never swept`);
    }
    for (const name of ['dev.log.reset', 'emulator.log.reset']) {
      assert.strictEqual(jetpack.exists(command.getTempPath(name)), false, `${name} sentinel must be swept`);
    }

    jetpack.remove(root);
  });
});
