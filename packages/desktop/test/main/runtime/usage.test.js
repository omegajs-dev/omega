// Main-layer tests for lib/usage.js: opens, hours-total accumulation, hours-this-session live.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

const STORAGE_KEY = 'usage';

async function reinitWithSnapshot(omega, snapshot) {
  // Reset and re-init with a planted previous snapshot.
  omega.usage.shutdown();
  omega.storage.set(STORAGE_KEY, snapshot);
  omega.usage.initialize(omega);
}

describe('usage (main)', () => {
  inApp('main', ({ test, after, steps, omega }) => {
    const step = steps();
    after(() => {
      omega.usage.shutdown();
      omega.storage.set(STORAGE_KEY, null);
      omega.usage.initialize(omega);
    });

    test('usage module wired on omega + initialized during boot', step(() => ({
      wired: typeof omega.usage,
      initialized: omega.usage._initialized,
    })), ({ wired, initialized }) => {
      assert.notStrictEqual(wired, 'undefined');
      assert.strictEqual(initialized, true);
    });

    test('opens() returns at least 1 (this launch)', step(() => {
      return omega.usage.opens();
    }), (opens) => assert.strictEqual(opens >= 1, true));

    test('hoursThisSession() is a small positive number', step(() => {
      const h = omega.usage.hoursThisSession();
      return { type: typeof h, h };
    }), ({ type, h }) => {
      assert.strictEqual(type, 'number');
      assert.strictEqual(h >= 0, true);
      assert.strictEqual(h < 1, true); // tests run in seconds, not hours
    });

    test('opens() bumps on each re-init', step(async () => {
      // Plant a known starting state so this test isn't sensitive to whatever
      // accumulated in the prior test's storage.
      omega.usage.shutdown();
      omega.storage.set('usage', { opens: 5, hoursTotal: 0, installedAt: '2024-01-01T00:00:00Z', lastLaunchAt: null, lastQuitAt: null });
      omega.usage.initialize(omega);
      const before = omega.usage.opens();
      omega.usage.shutdown();
      omega.usage.initialize(omega);
      return { before, after: omega.usage.opens() };
    }), ({ before, after }) => {
      assert.strictEqual(before, 6); // 5 + this re-init
      assert.strictEqual(after, before + 1); // 7
    });

    test('hoursTotal accumulates from a clean prior session (lastQuitAt set)', step(async () => {
      // Plant a 2-hour completed session.
      const launched = new Date(Date.now() - 3 * 60 * 60 * 1000); // 3h ago
      const quit     = new Date(Date.now() - 1 * 60 * 60 * 1000); // 1h ago = 2h session
      await reinitWithSnapshot(omega, {
        opens:        5,
        hoursTotal:   10,
        lastLaunchAt: launched.toISOString(),
        lastQuitAt:   quit.toISOString(),
        installedAt:  '2024-01-01T00:00:00.000Z',
      });
      // After re-init we should have hoursTotal = 10 + 2 = 12 (within rounding).
      return { ht: omega.usage.hoursTotal(), opens: omega.usage.opens() };
    }), ({ ht, opens }) => {
      assert.strictEqual(ht > 11.9, true);
      assert.strictEqual(ht < 12.1, true);
      assert.strictEqual(opens, 6);
    });

    test('hoursTotal does NOT accumulate when prior session crashed (lastQuitAt null)', step(async () => {
      await reinitWithSnapshot(omega, {
        opens:        3,
        hoursTotal:   5,
        lastLaunchAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(), // 1h ago
        lastQuitAt:   null, // crashed
        installedAt:  '2024-01-01T00:00:00.000Z',
      });
      // Should still be 5: crashed sessions don't credit hours.
      return omega.usage.hoursTotal();
    }), (value) => assert.strictEqual(value, 5));

    test('installedAt persists across re-inits', step(async () => {
      await reinitWithSnapshot(omega, {
        opens:        2,
        hoursTotal:   1,
        installedAt:  '2023-06-15T10:00:00.000Z',
        lastLaunchAt: new Date().toISOString(),
        lastQuitAt:   null,
      });
      return omega.usage.installedAt();
    }), (value) => assert.strictEqual(value, '2023-06-15T10:00:00.000Z'));

    test('toJSON includes opens, hoursTotal, hoursThisSession, installedAt', step(() => {
      const j = omega.usage.toJSON();
      return {
        opens: typeof j.opens,
        hoursTotal: typeof j.hoursTotal,
        hoursThisSession: typeof j.hoursThisSession,
        hasInstalledAt: 'installedAt' in j,
      };
    }), ({ opens, hoursTotal, hoursThisSession, hasInstalledAt }) => {
      assert.strictEqual(opens, 'number');
      assert.strictEqual(hoursTotal, 'number');
      assert.strictEqual(hoursThisSession, 'number');
      assert.strictEqual(hasInstalledAt, true);
    });

    test('IPC handler desktop:usage:get returns the snapshot', step(async () => {
      const snap = await omega.ipc.invoke('desktop:usage:get');
      return { snapOpens: snap.opens, opens: omega.usage.opens() };
    }), ({ snapOpens, opens }) => assert.strictEqual(snapOpens, opens));
  });
});
