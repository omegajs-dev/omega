// Build-layer tests for the locked-console refusal. The process list is
// injected, so both verdicts are provable without a Windows box.

const path = require('path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/desktop/test');

const lock = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'lib', 'sign-helpers', 'console-lock.js'));

describe('console-lock: LogonUI.exe in the process list is a locked console', () => {
  test("tasklist's CSV with the lock-screen process reads as locked, without it as not", () => {
    assert.strictEqual(lock.isConsoleLocked('"LogonUI.exe","2012","Console","1","71,284 K"\r\n'), true);
    assert.strictEqual(lock.isConsoleLocked('INFO: No tasks are running which match the specified criteria.'), false);
    assert.strictEqual(lock.isConsoleLocked(''), false);
  });

  test('a locked console is refused, naming LogonUI.exe and the fix', async () => {
    const ran = [];
    const exec = (out) => async (cmd) => { ran.push(cmd); return out; };

    let threw;
    try {
      await lock.assertConsoleUnlocked({ platform: 'win32', exec: exec('"LogonUI.exe","2012","Console","1","71,284 K"') });
    } catch (e) { threw = e; }
    assert.notStrictEqual(threw, undefined);
    assert.match(threw.message, /console session is locked/);
    assert.match(threw.message, /LogonUI\.exe/);
    assert.match(threw.message, /Unlock the box/);
    // The filter and the headerless CSV are what isConsoleLocked reads.
    assert.deepStrictEqual(ran, ['tasklist /fi "IMAGENAME eq LogonUI.exe" /fo csv /nh']);

    await lock.assertConsoleUnlocked({ platform: 'win32', exec: exec('INFO: No tasks are running which match the specified criteria.') });
  });

  test('off Windows there is no lock screen and nothing is run', async () => {
    const ran = [];
    await lock.assertConsoleUnlocked({ platform: 'darwin', exec: async (cmd) => { ran.push(cmd); return '"LogonUI.exe"'; } });
    assert.deepStrictEqual(ran, []);
  });
});
