/**
 * Main-layer test: main's half of the notes feature (src/lib/notes.js), wired
 * onto the REAL booted instance the harness hands every main suite: real
 * omega.ipc, real omega.storage (the app store), real omega.auth.
 *
 * The harness never runs this project's src/main.js, so each test wires the
 * module itself and tears it down, leaving the harness instance as it found it.
 * A main file loads whole inside the app, so the helpers below are reachable
 * in each case; a case returns plain facts its check reads in Node.
 */
const path = require('path');
const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

const notes = require(path.join(__dirname, '..', '..', 'src', 'lib', 'notes.js'));

const COUNT_KEY = 'notes.count';

// Wire, run, and always tear down (a second handle() on one channel throws)
async function withNotes(omega, fn) {
  const teardown = notes.initialize(omega);
  try {
    return await fn();
  } finally {
    teardown();
    omega.storage.delete(COUNT_KEY);
  }
}

// A renderer's one-way message, through Electron's real ipcMain dispatch
function reportFromRenderer(payload) {
  require('electron').ipcMain.emit('notes:report', {}, payload);
}

describe('notes: main-process IPC, app store and auth', () => {
  inApp('main', ({ test, steps, omega }) => {
    const step = steps();

    test('notes:count answers the app store\'s last count, 0 before any report', step(() => withNotes(omega, async () => {
      omega.storage.delete(COUNT_KEY);
      const empty = await omega.ipc.invoke('notes:count');

      omega.storage.set(COUNT_KEY, 5);
      const five = await omega.ipc.invoke('notes:count');

      return { empty, five };
    })), ({ empty, five }) => {
      assert.deepStrictEqual(empty, { count: 0 });
      assert.deepStrictEqual(five, { count: 5 });
    });

    test('a renderer report lands in the app store, and notes:count answers it', step(() => withNotes(omega, async () => {
      reportFromRenderer({ count: 3 });

      return {
        stored: omega.storage.get(COUNT_KEY),
        answer: await omega.ipc.invoke('notes:count'),
        trayLabel: notes.trayLabel(omega),
      };
    })), ({ stored, answer, trayLabel }) => {
      assert.strictEqual(stored, 3);
      assert.deepStrictEqual(answer, { count: 3 });
      assert.strictEqual(trayLabel, 'Notes: 3');
    });

    test('a report with no valid count is ignored (zero-trust payloads)', step(() => withNotes(omega, async () => {
      omega.storage.set(COUNT_KEY, 2);

      for (const payload of [{ count: -1 }, { count: 1.5 }, { count: '4' }, {}, null]) {
        reportFromRenderer(payload);
      }

      return omega.storage.get(COUNT_KEY);
    })), (value) => assert.strictEqual(value, 2));

    test('a sign-out clears the count; the signed-out catch-up at boot does not', step(() => withNotes(omega, async () => {
      const auth = omega.auth;
      const User = auth.user.constructor;

      omega.storage.set(COUNT_KEY, 4);

      // listen() delivers its catch-up (signed out, in this harness) a
      // microtask later: that must leave the count alone
      await Promise.resolve();
      const afterCatchUp = omega.storage.get(COUNT_KEY);

      // Land a signed-in state, then a signed-out one, the way the framework's
      // own auth suite drives listeners
      auth._land(new User({}, { uid: 'notes-test', email: 'notes@example.com' }));
      const afterSignIn = omega.storage.get(COUNT_KEY);

      auth._land(new User());
      const keptAfterSignOut = omega.storage.has(COUNT_KEY);

      return { afterCatchUp, afterSignIn, keptAfterSignOut };
    })), ({ afterCatchUp, afterSignIn, keptAfterSignOut }) => {
      assert.strictEqual(afterCatchUp, 4);
      assert.strictEqual(afterSignIn, 4);
      assert.strictEqual(keptAfterSignOut, false);
    });

    test('the teardown unregisters every channel it wired', step(async () => {
      const teardown = notes.initialize(omega);

      const wired = {
        handler: omega.ipc.hasHandler('notes:count'),
        listeners: omega.ipc.listenerCount('notes:report'),
      };

      teardown();

      return {
        wired,
        unwired: {
          handler: omega.ipc.hasHandler('notes:count'),
          listeners: omega.ipc.listenerCount('notes:report'),
        },
      };
    }), ({ wired, unwired }) => {
      assert.strictEqual(wired.handler, true);
      assert.strictEqual(wired.listeners, 1);
      assert.strictEqual(unwired.handler, false);
      assert.strictEqual(unwired.listeners, 0);
    });
  });
});
