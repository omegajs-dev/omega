/**
 * The suites on the Firebase emulators declare the firebase CLI and a JVM with the
 * kit's `needs`: on a PATH with node and no firebase, a manager suite, a client suite
 * and the journey each fail naming the tool, never skip quietly, and the root's
 * `workkit tools` lists both for a cloud setup. A CI run still skips the journey first.
 * Run: npm test -- scripts/emulator-tools.test.js
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, test, mkTmp, run, runKitFixture, verbEnv, marksOf } = require('@omega.js/devkit/test');
const { kitBin } = require('@omega.js/devkit/test/run-kit');
const { e2eSkipReason } = require('@omega.js/devkit/test/e2e-harness');

const ROOT = path.join(__dirname, '..');
// Each suite as the runner names it, from the folder it starts in.
const JOURNEY = 'test/e2e/journey.serial.test.js';

/** A run's env whose PATH holds this node alone, outside a cloud session, where `needs` throws. */
function nodeOnlyEnv(extra = {}) {
  const bin = mkTmp('omega-node-only-');
  fs.symlinkSync(process.execPath, path.join(bin, 'node'));
  return { PATH: bin, CLAUDE_CODE_REMOTE: '', ...extra };
}

/**
 * Runs one suite file on the kit's runner and asserts it failed naming firebase. No case
 * skipped: the runner lists each skip after its totals as `⊘ <file> › <case>`.
 */
function assertFailsNamingFirebase(home, file, extra) {
  const { status, output, lines } = runKitFixture(home, [file], nodeOnlyEnv(extra));
  assert.notStrictEqual(status, 0, output);
  assert.match(output, /needs firebase/, output);
  assert.deepStrictEqual(lines.filter((line) => line.startsWith(`⊘ ${file} › `)), [], output);
}

describe('emulator-tools', () => {
  test('a manager emulator suite fails naming firebase on a PATH with node and no firebase', () => {
    assertFailsNamingFirebase(path.join(ROOT, 'packages', 'manager'), 'test/services/chat.test.js');
  });

  test('a client emulator suite fails naming firebase on a PATH with node and no firebase', () => {
    assertFailsNamingFirebase(path.join(ROOT, 'packages', 'client'), 'test/auth/state.test.js');
  });

  test('the root\'s workkit tools lists firebase and java', () => {
    const { status, output } = run(process.execPath, [kitBin(), 'tools'], { cwd: ROOT, env: verbEnv({ NO_COLOR: '1' }) });
    assert.strictEqual(status, 0, output);
    const tools = output.split('\n').map((line) => line.trim());
    assert.ok(tools.includes('firebase') && tools.includes('java'), output);
  });

  test('a journey run nothing skips fails naming firebase, without OMEGA_JOURNEY_STRICT', () => {
    assertFailsNamingFirebase(ROOT, JOURNEY, { OMEGA_SKIP_E2E: '', OMEGA_SKIP_JOURNEY: '', OMEGA_JOURNEY_STRICT: '' });
  });

  test('a CI run skips the journey for CI, and never asks for firebase', () => {
    const env = nodeOnlyEnv({ CI: 'true', OMEGA_SKIP_E2E: '', OMEGA_SKIP_JOURNEY: '' });
    const { status, output } = runKitFixture(ROOT, [JOURNEY], env);
    assert.strictEqual(status, 0, output);
    const marks = marksOf(output, JOURNEY);
    const reason = e2eSkipReason({ CI: 'true' });
    assert.ok(marks.length > 0, `the journey lists its cases:\n${output}`);
    assert.deepStrictEqual(marks.filter((mark) => !(mark.startsWith('⊘ ') && mark.endsWith(`: ${reason}`))), [], output);
    assert.doesNotMatch(output, /needs firebase/, output);
  });
});
