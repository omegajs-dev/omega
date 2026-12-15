const assert = require('node:assert/strict');
const { describe, test, clientPage, PAGE_CONFIG } = require('../lib/door.js');

// What the stored entry holds once the client boots over <stored> left by an earlier visit.
async function bootOver(stored) {
  const { call } = await clientPage();
  return call(async ({ omega }, entry, config) => {
    localStorage.setItem('omega_device', JSON.stringify(entry));
    await omega.initialize(config);
    return JSON.parse(localStorage.getItem('omega_device'));
  }, stored, PAGE_CONFIG);
}

describe('device', () => {
  test('Device Module > should expose expected methods', async () => {
    const { call } = await clientPage({ config: PAGE_CONFIG });
    const names = ['getUsageDuration', 'getSessionDuration', 'getInstalledDate', 'getSessionCount', 'getBindingData', 'reset'];
    assert.deepStrictEqual(await call(({ omega }, asked) => asked.filter((name) => typeof omega.device[name] !== 'function'), names), []);
  });

  test('Device Module > should return positive usage duration', async () => {
    const { call } = await clientPage({ config: PAGE_CONFIG });
    assert.ok(await call(({ omega }) => omega.device.getUsageDuration('milliseconds')) >= 0);
  });

  test('Device Module > should return duration in different units', async () => {
    const { call } = await clientPage({ config: PAGE_CONFIG });
    const { ms, sec } = await call(({ omega }) => ({
      ms: omega.device.getUsageDuration('milliseconds'),
      sec: omega.device.getUsageDuration('seconds'),
    }));
    assert.ok(ms >= sec);
  });

  test('Device Module > should return session count >= 1', async () => {
    const { call } = await clientPage({ config: PAGE_CONFIG });
    assert.ok(await call(({ omega }) => omega.device.getSessionCount()) >= 1);
  });

  test('Device Module > should return installed date as Date object', async () => {
    const { call } = await clientPage({ config: PAGE_CONFIG });
    const { isDate, time, installed } = await call(({ omega }) => {
      const date = omega.device.getInstalledDate();
      return { isDate: date instanceof Date, time: date.getTime(), installed: omega.device.data.installed };
    });
    assert.strictEqual(isDate, true);
    assert.strictEqual(time, installed);
  });

  test('Device Module > should return binding data with expected structure', async () => {
    const { call } = await clientPage({ config: PAGE_CONFIG });
    const data = await call(({ omega }) => omega.device.getBindingData());
    assert.strictEqual(typeof data.installed, 'number');
    assert.strictEqual(typeof data.session.count, 'number');
    assert.strictEqual(typeof data.duration.total.seconds, 'number');
    assert.strictEqual(typeof data.duration.session.seconds, 'number');
    assert.strictEqual(typeof data.version.isNew, 'boolean');
  });

  test('Device Module > should reset usage data', async () => {
    const { call } = await clientPage({ config: PAGE_CONFIG });
    const reset = await call(async ({ omega }) => {
      await omega.device.reset();
      return { sessions: omega.device.getSessionCount(), isNew: omega.device.isNewVersion };
    });
    assert.deepStrictEqual(reset, { sessions: 1, isNew: false });
  });

  // Raw JSON.parse output is unvalidated external state: an entry with a stale
  // lastActive and NO session key must not break initialize().
  test('Device Module: malformed stored data > should survive a stored entry missing the session branch', async () => {
    const data = await bootOver({ installed: 1, lastActive: 1 });
    // installed: 1 proves the stored entry was actually read (a fresh
    // first-time payload would stamp installed with the current time)
    assert.strictEqual(data.installed, 1);
    assert.strictEqual(data.session.count, 1);
    assert.strictEqual(typeof data.session.started, 'number');
  });

  test('Device Module: primitive stored data > should treat a stored primitive as first-time data, not break boot', async () => {
    const data = await bootOver(5);
    assert.strictEqual(data.session.count, 1);
    assert.strictEqual(typeof data.installed, 'number');
  });
});
