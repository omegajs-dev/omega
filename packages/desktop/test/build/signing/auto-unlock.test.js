// Build-layer tests for the SafeNet PIN watcher. The desktop it types into is
// behind a driver seam, so what is proven here is the loop: the dialog is found,
// the PIN and Enter go in, and the dialog closing (or not) is reported.

const path = require('path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/desktop/test');

const { startAutoUnlock } = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'sign-helpers', 'auto-unlock.js'));

// Milliseconds, so a case is over in well under a second.
const FAST = { pollIntervalMs: 5, pollTimeoutMs: 500, preTypeDelayMs: 1, perCharDelayMs: 0, confirmMs: 60 };

function fakeLogger() {
  const lines = [];
  return {
    lines,
    log:  (m) => lines.push(`log: ${m}`),
    warn: (m) => lines.push(`warn: ${m}`),
  };
}

// Node's t.waitFor retries until its function stops throwing, so the wait asserts the line.
const loggedLine = (t, logger, text) => t.waitFor(() => assert.ok(logger.lines.some((l) => l.includes(text))), { timeout: 2000, interval: 5 });

describe('auto-unlock: the Token Logon watcher, typed and confirmed', () => {
  test('the PIN and Enter go into the dialog, and the dialog closing is reported', async (t) => {
    const logger = fakeLogger();
    const typed  = [];
    let open = true;
    const driver = {
      findTokenLogonWindow: async () => (open ? 'Token Logon' : null),
      typeText:   async (t) => typed.push(t),
      pressEnter: async () => { typed.push('<Enter>'); open = false; },
    };

    const unlock = startAutoUnlock({ password: 'ab1', logger, driver, timings: FAST, platform: 'win32' });
    await loggedLine(t, logger, 'dialog closed');
    unlock.stop();

    assert.deepStrictEqual(typed, ['a', 'b', '1', '<Enter>']);
    assert.strictEqual(logger.lines.some((l) => l.includes('password typed + Enter pressed')), true);
    assert.strictEqual(logger.lines.some((l) => l.startsWith('warn:')), false);
  });

  test('a dialog still open after typing is called out: the keystrokes did not reach it', async (t) => {
    // A locked console does exactly this: the window is enumerable, the keys land on the lock screen.
    const logger = fakeLogger();
    const driver = {
      findTokenLogonWindow: async () => 'Token Logon',
      typeText:   async () => {},
      pressEnter: async () => {},
    };

    const unlock = startAutoUnlock({ password: 'ab1', logger, driver, timings: FAST, platform: 'win32' });
    await loggedLine(t, logger, 'still open');
    unlock.stop();

    const warning = logger.lines.find((l) => l.includes('still open'));
    assert.strictEqual(warning.startsWith('warn:'), true);
    assert.match(warning, /keystrokes did not reach it/);
    assert.match(warning, /console session locked/);
  });

  test('no dialog within the poll window is a warning, and stop() ends the watch silently', async (t) => {
    const logger = fakeLogger();
    const driver = {
      findTokenLogonWindow: async () => null,
      typeText:   async () => { throw new Error('nothing should be typed'); },
      pressEnter: async () => { throw new Error('nothing should be typed'); },
    };

    startAutoUnlock({ password: 'ab1', logger, driver, timings: FAST, platform: 'win32' });
    await loggedLine(t, logger, 'timed out');

    // Stopped watchers say nothing more: signtool finished on its own.
    const quiet = fakeLogger();
    const unlock = startAutoUnlock({ password: 'ab1', logger: quiet, driver, timings: FAST, platform: 'win32' });
    unlock.stop();
    await new Promise((r) => setTimeout(r, FAST.pollTimeoutMs + 50));
    assert.strictEqual(quiet.lines.some((l) => l.startsWith('warn:')), false);

    // Off Windows, or with no PIN, the watcher is a no-op.
    assert.strictEqual(typeof startAutoUnlock({ password: 'x', driver, platform: 'darwin' }).stop, 'function');
    assert.strictEqual(typeof startAutoUnlock({ password: '', driver, platform: 'win32' }).stop, 'function');
  });
});
