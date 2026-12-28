// Main-process tests for lib/app-state.js: storage-backed launch flags + crash sentinel.
//
// The harness already booted omega once, which incremented launchCount and seeded
// state. We test by calling appState.reset() then re-initializing with crafted
// storage state to simulate first-launch / repeat-launch / crash-recovery / upgrade.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');
const { heldQuit, calledOffQuit } = require('../../lib/_held-quit.js');

const STORAGE_KEY = 'appState';
const LAST_QUIT = 1_700_007_200_000;

describe('app-state (main)', () => {
  inApp('main', ({ test, after, steps, omega }) => {
    const step = steps();
    after(async () => {
      // Restore a sane state for any later suites that look at appState.
      omega.appState.reset();
      // Mark _initialized=false so we can re-init cleanly.
      omega.appState._initialized = false;
      await omega.appState.initialize(omega);
    });

    test('initialize ran during boot', step(() => {
      return omega.appState._initialized;
    }), (value) => assert.strictEqual(value, true));

    test('first launch: flags + counters seeded correctly', step(async () => {
      omega.appState.reset();
      omega.appState._initialized = false;
      await omega.appState.initialize(omega);

      return {
        firstLaunch: omega.appState.isFirstLaunch(),
        launchCount: omega.appState.getLaunchCount(),
        installedAtIsDate: omega.appState.getInstalledAt() instanceof Date,
        lastLaunchAt: omega.appState.getLastLaunchAt(),
        recovered: omega.appState.recoveredFromCrash(),
      };
    }), ({ firstLaunch, launchCount, installedAtIsDate, lastLaunchAt, recovered }) => {
      assert.strictEqual(firstLaunch, true);
      assert.strictEqual(launchCount, 1);
      assert.ok(installedAtIsDate);
      assert.strictEqual(lastLaunchAt, null);
      assert.strictEqual(recovered, false);
    });

    test('second launch: not first, count incremented, lastLaunchAt populated', step(async () => {
      omega.appState.reset();
      omega.appState._initialized = false;
      await omega.appState.initialize(omega);

      // Simulate a graceful quit from the first launch.
      const after1 = omega.storage.get(STORAGE_KEY);
      after1.sentinel  = false;
      after1.lastQuitAt = Date.now();
      omega.storage.set(STORAGE_KEY, after1);

      // Boot again.
      omega.appState._initialized = false;
      await omega.appState.initialize(omega);

      return {
        firstLaunch: omega.appState.isFirstLaunch(),
        launchCount: omega.appState.getLaunchCount(),
        lastLaunchAtIsDate: omega.appState.getLastLaunchAt() instanceof Date,
        recovered: omega.appState.recoveredFromCrash(),
      };
    }), ({ firstLaunch, launchCount, lastLaunchAtIsDate, recovered }) => {
      assert.strictEqual(firstLaunch, false);
      assert.strictEqual(launchCount, 2);
      assert.ok(lastLaunchAtIsDate);
      assert.strictEqual(recovered, false);
    });

    test('crash detection: previous launch left sentinel and no quit timestamp', step(async () => {
      // Seed storage with a "we were running and never gracefully quit" state.
      omega.storage.set(STORAGE_KEY, {
        installedAt:  Date.now() - 10000,
        launchCount:  3,
        lastLaunchAt: Date.now() - 1000,
        lastQuitAt:   null,                 // never quit gracefully
        sentinel:     true,                 // was running
        version:      '1.0.0',
      });

      omega.appState._initialized = false;
      await omega.appState.initialize(omega);

      return { recovered: omega.appState.recoveredFromCrash(), launchCount: omega.appState.getLaunchCount() };
    }), ({ recovered, launchCount }) => {
      assert.strictEqual(recovered, true);
      assert.strictEqual(launchCount, 4);
    });

    test('graceful quit: sentinel cleared on next boot, no crash flag', step(async () => {
      omega.storage.set(STORAGE_KEY, {
        installedAt:  Date.now() - 10000,
        launchCount:  5,
        lastLaunchAt: Date.now() - 1000,
        lastQuitAt:   Date.now() - 500,    // graceful quit happened
        sentinel:     false,
        version:      '1.0.0',
      });

      omega.appState._initialized = false;
      await omega.appState.initialize(omega);

      return { recovered: omega.appState.recoveredFromCrash(), launchCount: omega.appState.getLaunchCount() };
    }), ({ recovered, launchCount }) => {
      assert.strictEqual(recovered, false);
      assert.strictEqual(launchCount, 6);
    });

    test('version upgrade: previousVersion populated when version changes', step(async () => {
      omega.storage.set(STORAGE_KEY, {
        installedAt:  Date.now() - 10000,
        launchCount:  10,
        lastLaunchAt: Date.now() - 1000,
        lastQuitAt:   Date.now() - 500,
        sentinel:     false,
        version:      '0.0.0-before',     // no version this app ever runs as
      });

      omega.appState._initialized = false;
      await omega.appState.initialize(omega);

      return {
        running: omega.getVersion(),
        version: omega.appState.getVersion(),
        previousVersion: omega.appState.getPreviousVersion(),
        upgraded: omega.appState.wasUpgraded(),
      };
    }), ({ running, version, previousVersion, upgraded }) => {
      assert.strictEqual(version, running);
      assert.strictEqual(previousVersion, '0.0.0-before');
      assert.strictEqual(upgraded, true);
    });

    test('no version change: wasUpgraded false, previousVersion preserved', step(async () => {
      // Seed with a previousVersion that should NOT be overwritten when version doesn't change.
      omega.storage.set(STORAGE_KEY, {
        installedAt:     Date.now() - 10000,
        launchCount:     20,
        lastLaunchAt:    Date.now() - 1000,
        lastQuitAt:      Date.now() - 500,
        sentinel:        false,
        version:         omega.getVersion(),
        previousVersion: '0.9.0',
      });

      omega.appState._initialized = false;
      await omega.appState.initialize(omega);

      return { upgraded: omega.appState.wasUpgraded(), previousVersion: omega.appState.getPreviousVersion() };
    }), ({ upgraded, previousVersion }) => {
      assert.strictEqual(upgraded, false);
      // Should preserve the historical previousVersion rather than nuking it.
      assert.strictEqual(previousVersion, '0.9.0');
    });

    test('launchedFromDeepLink: defaults false, set/cleared via setter', step(() => {
      const initial = omega.appState.launchedFromDeepLink();
      omega.appState.setLaunchedFromDeepLink(true);
      const set = omega.appState.launchedFromDeepLink();
      omega.appState.setLaunchedFromDeepLink(false);
      return { initial, set, cleared: omega.appState.launchedFromDeepLink() };
    }), ({ initial, set, cleared }) => {
      assert.strictEqual(initial, false);
      assert.strictEqual(set, true);
      assert.strictEqual(cleared, false);
    });

    test('launchedAtLogin returns a boolean', step(() => {
      return typeof omega.appState.launchedAtLogin();
    }), (value) => assert.strictEqual(value, 'boolean'));

    test('getLastQuitAt answers the quit time the last launch left, and null after a crash or on a first launch', step(async () => {
      const quitTime = async (record) => {
        if (record) omega.storage.set(STORAGE_KEY, record);
        else omega.appState.reset();
        omega.appState._initialized = false;
        await omega.appState.initialize(omega);
        const quit = omega.appState.getLastQuitAt();
        return quit && quit.getTime();
      };
      const base = { installedAt: LAST_QUIT - 10000, launchCount: 5, lastLaunchAt: LAST_QUIT - 1000, version: '1.0.0' };

      return {
        clean:   await quitTime({ ...base, lastQuitAt: LAST_QUIT, sentinel: false }),
        crashed: await quitTime({ ...base, lastQuitAt: null, sentinel: true }),
        first:   await quitTime(null),
      };
    }), ({ clean, crashed, first }) => {
      assert.strictEqual(clean, LAST_QUIT);
      assert.strictEqual(crashed, null);
      assert.strictEqual(first, null);
    });

    test('reset() wipes persisted state', step(() => {
      const before = omega.storage.has(STORAGE_KEY);
      omega.appState.reset();
      return { before, after: omega.storage.has(STORAGE_KEY) };
    }), ({ before, after: afterReset }) => {
      assert.strictEqual(before, true);
      assert.strictEqual(afterReset, false);
    });
  });

  // An app of its own, on the mark its own launch set, which only a quit clears.
  inApp('main', ({ test, waitFor, omega }) => {
    const mark = () => {
      const { sentinel, lastQuitAt } = omega.storage.get(STORAGE_KEY);
      return { sentinel, hasQuitTime: lastQuitAt !== null };
    };

    test('a quit that a window calls off leaves the crash mark set, so a later crash is still seen', () => (
      calledOffQuit(omega, () => omega.quit(), waitFor, async (ends) => ({ ends, ...mark() }))
    ), (value) => assert.deepStrictEqual(value, { ends: [], sentinel: true, hasQuitTime: false }));

    test('a quit that goes on has cleared the mark before the app is gone', () => heldQuit(omega, () => omega.quit(), async (ends) => {
      await waitFor(() => ends.length > 0);
      return ends;
    }, mark), (ends) => assert.deepStrictEqual(ends, [{ isHeld: false, sentinel: false, hasQuitTime: true }]));
  });
});
