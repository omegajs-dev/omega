// Main-layer tests for lib/usage.js: opens and installedAt read from app state,
// hours-total accumulation, hours-this-session live.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

const STORAGE_KEY = 'usage';

// A last session that launched at LAUNCHED and quit cleanly two hours later.
const INSTALLED = 1_600_000_000_000;
const INSTALLED_ISO = '2020-09-13T12:26:40.000Z';
const LAUNCHED = 1_700_000_000_000;
const QUIT = LAUNCHED + 2 * 60 * 60 * 1000;

// One app start over planted records, in boot order: app state first, then usage.
async function startWith(omega, { appState, usage }) {
  omega.usage.shutdown();
  omega.storage.set('appState', appState);
  omega.storage.set(STORAGE_KEY, usage);
  omega.appState._initialized = false;
  await omega.appState.initialize(omega);
  await omega.usage.initialize(omega);
}

function appStateRecord(over) {
  return { installedAt: INSTALLED, launchCount: 5, lastLaunchAt: LAUNCHED, lastQuitAt: QUIT, sentinel: false, version: '1.0.0', ...over };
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

    test('a start counts once: opens() answers app state\'s launch count', step(async () => {
      await startWith(omega, { appState: appStateRecord({ launchCount: 5 }), usage: { hoursTotal: 0 } });
      return { launchCount: omega.appState.getLaunchCount(), opens: omega.usage.opens() };
    }), ({ launchCount, opens }) => {
      assert.strictEqual(launchCount, 6);
      assert.strictEqual(opens, 6);
    });

    test('an old usage record gives up its own count: opens() follows app state and the stored usage keeps hoursTotal alone', step(async () => {
      await startWith(omega, {
        appState: appStateRecord({ launchCount: 5 }),
        usage:    { opens: 9, hoursTotal: 3, installedAt: '2019-01-01T00:00:00.000Z', lastLaunchAt: '2023-01-01T00:00:00.000Z', lastQuitAt: '2023-01-01T01:00:00.000Z' },
      });
      return { opens: omega.usage.opens(), stored: Object.keys(omega.storage.get(STORAGE_KEY)) };
    }), ({ opens, stored }) => {
      assert.strictEqual(opens, 6);
      assert.deepStrictEqual(stored, ['hoursTotal']);
    });

    test('hoursTotal adds the two hours of app state\'s last clean session', step(async () => {
      await startWith(omega, { appState: appStateRecord(), usage: { hoursTotal: 10 } });
      return omega.usage.hoursTotal();
    }), (value) => assert.strictEqual(value, 12));

    test('hoursTotal adds nothing for a last session with no quit time', step(async () => {
      await startWith(omega, { appState: appStateRecord({ lastQuitAt: null, sentinel: true }), usage: { hoursTotal: 5 } });
      return omega.usage.hoursTotal();
    }), (value) => assert.strictEqual(value, 5));

    test('installedAt() is the ISO text of app state\'s install date', step(async () => {
      await startWith(omega, { appState: appStateRecord(), usage: { hoursTotal: 1, installedAt: '2019-01-01T00:00:00.000Z' } });
      const planted = { usage: omega.usage.installedAt(), appState: omega.appState.getInstalledAt().toISOString() };

      // A first launch: neither record stored yet.
      omega.usage.shutdown();
      omega.appState.reset();
      omega.storage.set(STORAGE_KEY, null);
      omega.appState._initialized = false;
      await omega.appState.initialize(omega);
      await omega.usage.initialize(omega);
      const fresh = { usage: omega.usage.installedAt(), appState: omega.appState.getInstalledAt().toISOString() };
      return { planted, fresh };
    }), ({ planted, fresh }) => {
      assert.strictEqual(planted.usage, INSTALLED_ISO);
      assert.strictEqual(planted.appState, INSTALLED_ISO);
      assert.strictEqual(fresh.usage, fresh.appState);
    });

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
