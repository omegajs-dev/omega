const { describe, test, before, after, expect } = require('@omega.js/devkit/test');
require('./setup.js');
const { getOmega, TEST_CONFIG, createOmega, clearStorage, disposeOmega } = require('./helpers.js');

const beforeEachHook = clearStorage;

describe('device', () => {
  before(() => createOmega());
  after(() => disposeOmega());

  {
    let beforeHookRun;
    const beforeHook = () => (beforeHookRun ||= Promise.resolve().then(() => (async () => {
      await getOmega().initialize(TEST_CONFIG);
    })()));

    test('Device Module > should expose expected methods', async () => {
      await beforeHook();
      await beforeEachHook();
      const device = getOmega().device;
      expect(typeof device.getUsageDuration === 'function').toBeTruthy();
      expect(typeof device.getSessionDuration === 'function').toBeTruthy();
      expect(typeof device.getInstalledDate === 'function').toBeTruthy();
      expect(typeof device.getSessionCount === 'function').toBeTruthy();
      expect(typeof device.getBindingData === 'function').toBeTruthy();
      expect(typeof device.reset === 'function').toBeTruthy();
    });

    test('Device Module > should return positive usage duration', async () => {
      await beforeHook();
      await beforeEachHook();
      const ms = getOmega().device.getUsageDuration('milliseconds');
      expect(ms >= 0).toBeTruthy();
    });

    test('Device Module > should return duration in different units', async () => {
      await beforeHook();
      await beforeEachHook();
      const ms = getOmega().device.getUsageDuration('milliseconds');
      const sec = getOmega().device.getUsageDuration('seconds');
      expect(ms >= sec).toBeTruthy();
    });

    test('Device Module > should return session count >= 1', async () => {
      await beforeHook();
      await beforeEachHook();
      expect(getOmega().device.getSessionCount() >= 1).toBeTruthy();
    });

    test('Device Module > should return installed date as Date object', async () => {
      await beforeHook();
      await beforeEachHook();
      const date = getOmega().device.getInstalledDate();
      expect(date instanceof Date).toBeTruthy();
    });

    test('Device Module > should return binding data with expected structure', async () => {
      await beforeHook();
      await beforeEachHook();
      const data = getOmega().device.getBindingData();
      expect(typeof data.installed === 'number').toBeTruthy();
      expect(typeof data.session.count === 'number').toBeTruthy();
      expect(typeof data.duration.total.seconds === 'number').toBeTruthy();
      expect(typeof data.duration.session.seconds === 'number').toBeTruthy();
      expect(typeof data.version.isNew === 'boolean').toBeTruthy();
    });

    test('Device Module > should reset usage data', async () => {
      await beforeHook();
      await beforeEachHook();
      const device = getOmega().device;
      await device.reset();
      expect(device.getSessionCount()).toBe(1);
      expect(device.isNewVersion).toBe(false);
    });
  }

  {
    let priorLocalStorage;

    let beforeHook2Run;
    const beforeHook2 = () => (beforeHook2Run ||= Promise.resolve().then(() => (async () => {
      await getOmega().initialize(TEST_CONFIG);
    })()));

    // Earlier suite files remove/replace global.localStorage — install a
    // known-good one for this test (device.js reads the bare identifier)
    // and restore whatever was there afterwards.
    const beforeEachHook2 = () => {
      priorLocalStorage = global.localStorage;
      const store = {};
      global.localStorage = {
        getItem: (key) => (key in store ? store[key] : null),
        setItem: (key, value) => { store[key] = String(value); },
        removeItem: (key) => { delete store[key]; },
        clear: () => { Object.keys(store).forEach((key) => delete store[key]); },
      };
    };

    const afterEachHook = () => {
      global.localStorage = priorLocalStorage;
    };

    test('Device Module — malformed stored data (wave-4 F6) > should survive a stored entry missing the session branch', async (t) => {
      await beforeHook2();
      await beforeEachHook();
      beforeEachHook2();
      t.after(afterEachHook);
      // Raw JSON.parse output is unvalidated external state — an entry with a
      // stale lastActive and NO session key must not break initialize().
      global.localStorage.setItem('omega_device', JSON.stringify({
        installed: 1,
        lastActive: 1,
      }));

      const DeviceModule = (await import('../src/modules/device.js')).default;
      const device = new DeviceModule(getOmega());
      const data = await device.initialize();

      // installed: 1 proves the stored entry was actually read (a fresh
      // first-time payload would stamp installed with the current time)
      expect(data.installed).toBe(1);
      expect(data.session.count).toBe(1);
      expect(typeof data.session.started === 'number').toBeTruthy();
    });
  }

  {
    let priorLocalStorage;

    let beforeHook3Run;
    const beforeHook3 = () => (beforeHook3Run ||= Promise.resolve().then(() => (async () => {
      await getOmega().initialize(TEST_CONFIG);
    })()));

    const beforeEachHook3 = () => {
      priorLocalStorage = global.localStorage;
      const store = {};
      global.localStorage = {
        getItem: (key) => (key in store ? store[key] : null),
        setItem: (key, value) => { store[key] = String(value); },
        removeItem: (key) => { delete store[key]; },
        clear: () => { Object.keys(store).forEach((key) => delete store[key]); },
      };
    };

    const afterEachHook2 = () => {
      global.localStorage = priorLocalStorage;
    };

    test('Device Module — primitive stored data (wave-4 B3) > should treat a stored primitive as first-time data, not break boot', async (t) => {
      await beforeHook3();
      await beforeEachHook();
      beforeEachHook3();
      t.after(afterEachHook2);
      global.localStorage.setItem('omega_device', JSON.stringify(5));

      const DeviceModule = (await import('../src/modules/device.js')).default;
      const device = new DeviceModule(getOmega());
      const data = await device.initialize();

      expect(data.session.count).toBe(1);
      expect(typeof data.installed === 'number').toBeTruthy();
    });
  }
});
