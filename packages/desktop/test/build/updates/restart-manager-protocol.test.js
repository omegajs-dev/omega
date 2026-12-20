// Build-layer tests for lib/restart-manager/protocol.js: the protocol v1 SSOT
// both @omega.js/desktop and the Restart Manager app import. Pure functions, plain Node.

const path = require('path');
const protocol = require('../../../dist/lib/restart-manager/protocol.js');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/desktop/test');

describe('restart-manager protocol SSOT (build)', () => {
  const step = steps();

  test('constants: PROTOCOL_VERSION=1, endpoints complete and /v1/-prefixed', step(() => {
    assert.strictEqual(protocol.PROTOCOL_VERSION, 1);
    const endpoints = ['health', 'register', 'deregister', 'apps'];
    for (const key of endpoints) {
      assert.strictEqual(typeof protocol.ENDPOINTS[key], 'string');
      assert.strictEqual(protocol.ENDPOINTS[key].startsWith('/v1/'), true);
    }
    // No /v1/quit: RM self-updates via @omega.js/desktop's autoUpdater; nothing external quits it.
    assert.strictEqual(Object.keys(protocol.ENDPOINTS).length, endpoints.length);
  }));

  test('resolveSharedRoot: default under appData, OMEGA_RM_ROOT override wins', step(() => {
    const def = protocol.resolveSharedRoot('/x/appData', { env: {} });
    assert.strictEqual(def, path.join('/x/appData', 'restart-manager'));

    const overridden = protocol.resolveSharedRoot('/x/appData', { env: { OMEGA_RM_ROOT: '/tmp/rm-isolated' } });
    assert.strictEqual(overridden, '/tmp/rm-isolated');
  }));

  test('path derivations hang off the shared root', step(() => {
    const root = '/x/appData/restart-manager';
    assert.strictEqual(protocol.getRuntimePath(root), path.join(root, 'runtime.json'));
    assert.strictEqual(protocol.getAppDir(root), path.join(root, 'app'));
    assert.strictEqual(protocol.getLockPath(root), path.join(root, 'install.lock'));
  }));

  test('getInstalledAppPath: mac/linux in app/, win in LOCALAPPDATA Programs; unknown throws', step(() => {
    const root = '/r';
    assert.strictEqual(protocol.getInstalledAppPath(root, 'darwin'), path.join(root, 'app', 'Restart Manager.app'));
    assert.strictEqual(protocol.getInstalledAppPath(root, 'linux'), path.join(root, 'app', 'Restart-Manager.AppImage'));

    // Windows: the NSIS per-user install location (self-updatable by
    // electron-updater): NOT the shared root.
    const win = protocol.getInstalledAppPath(root, 'win32', { env: { LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local' } });
    assert.strictEqual(win, path.join('C:\\Users\\x\\AppData\\Local', 'Programs', 'Restart Manager', 'Restart Manager.exe'));
    assert.throws(() => protocol.getInstalledAppPath(root, 'win32', { env: {} }));
    assert.throws(() => protocol.getInstalledAppPath(root, 'freebsd'));
  }));

  test('validateRuntime: accepts the contract example', step(() => {
    const result = protocol.validateRuntime({
      protocolVersion: 1,
      port: 41234,
      pid: 4242,
      version: '1.0.0',
      environment: 'production',
      startedAt: new Date().toISOString(),
    });
    assert.strictEqual(result.valid, true);
    assert.strictEqual(result.errors.length, 0);
  }));

  test('validateRuntime: rejects wrong version / bad port / bad pid / non-object', step(() => {
    const base = { protocolVersion: 1, port: 4000, pid: 1, version: '1.0.0', environment: 'production', startedAt: 'x' };

    assert.strictEqual(protocol.validateRuntime({ ...base, protocolVersion: 2 }).valid, false);
    assert.strictEqual(protocol.validateRuntime({ ...base, port: 0 }).valid, false);
    assert.strictEqual(protocol.validateRuntime({ ...base, port: 70000 }).valid, false);
    assert.strictEqual(protocol.validateRuntime({ ...base, port: '80' }).valid, false);
    assert.strictEqual(protocol.validateRuntime({ ...base, pid: undefined }).valid, false);
    for (const notObject of [null, []]) {
      assert.deepStrictEqual(protocol.validateRuntime(notObject), {
        valid: false, errors: [{ field: '', message: 'runtime must be an object' }],
      });
    }

    // Errors carry field names so callers can log precisely.
    const bad = protocol.validateRuntime({ ...base, port: 0, pid: -1 });
    const fields = bad.errors.map((e) => e.field);
    assert.ok(fields.includes('port'), `expected ${JSON.stringify(fields)} to include ${JSON.stringify('port')}`);
    assert.ok(fields.includes('pid'), `expected ${JSON.stringify(fields)} to include ${JSON.stringify('pid')}`);
  }));

  test('validateRegisterPayload: accepts a wire-ready payload', step(() => {
    const result = protocol.validateRegisterPayload({
      protocolVersion: 1,
      id: 'somiibo',
      name: 'Somiibo',
      pid: 1234,
      path: '/Applications/Somiibo.app/Contents/MacOS/Somiibo',
      version: '2.0.0',
      environment: 'production',
    });
    assert.strictEqual(result.valid, true);
  }));

  test('validateRegisterPayload: rejects each bad field with a named error', step(() => {
    const good = {
      protocolVersion: 1, id: 'app', name: 'App', pid: 1,
      path: '/abs/path', version: '1.0.0', environment: 'production',
    };
    const cases = [
      [{ ...good, protocolVersion: 99 }, 'protocolVersion'],
      [{ ...good, id: '' },              'id'],
      [{ ...good, name: 7 },             'name'],
      [{ ...good, pid: 1.5 },            'pid'],
      [{ ...good, path: 'relative/x' },  'path'],
      [{ ...good, version: '' },         'version'],
      [{ ...good, environment: 'prod' }, 'environment'],
    ];
    for (const [payload, field] of cases) {
      const result = protocol.validateRegisterPayload(payload);
      assert.strictEqual(result.valid, false);
      const named = result.errors.map((e) => e.field);
      assert.ok(named.includes(field), `expected ${JSON.stringify(named)} to include ${JSON.stringify(field)}`);
    }
  }));

  test('validateRegisterPayload: a null or array payload is not an object', step(() => {
    for (const notObject of [null, []]) {
      assert.deepStrictEqual(protocol.validateRegisterPayload(notObject), {
        valid: false, errors: [{ field: '', message: 'payload must be an object' }],
      });
    }
  }));

  test('validateDeregisterPayload: id + pid required', step(() => {
    assert.strictEqual(protocol.validateDeregisterPayload({ id: 'app', pid: 12 }).valid, true);
    assert.strictEqual(protocol.validateDeregisterPayload({ id: '', pid: 12 }).valid, false);
    assert.strictEqual(protocol.validateDeregisterPayload({ id: 'app' }).valid, false);
    assert.deepStrictEqual(protocol.validateDeregisterPayload(null), {
      valid: false, errors: [{ field: '', message: 'payload must be an object' }],
    });
  }));

  test('buildRegisterPayload stamps protocolVersion and round-trips validation', step(() => {
    const payload = protocol.buildRegisterPayload({
      id: 'somiibo',
      name: 'Somiibo',
      pid: 999,
      path: '/Applications/Somiibo.app/Contents/MacOS/Somiibo',
      version: '2.0.0',
      environment: 'development',
    });
    assert.strictEqual(payload.protocolVersion, protocol.PROTOCOL_VERSION);
    assert.strictEqual(protocol.validateRegisterPayload(payload).valid, true);
  }));
});
