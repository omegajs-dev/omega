const assert = require('node:assert/strict');
const { describe, test, before, after, withEnv } = require('@omega.js/devkit/test');
require('../lib/setup.js');
const { createOmega, clearStorage, disposeOmega } = require('../lib/helpers.js');

const beforeEachHook = clearStorage;

// modules/dev-ports.js is the ONE home of the local port chain: the
// OMEGA_*_PORT env channel first, then the `dev.ports` map the caller was given,
// then a loud miss. The Omega class and desktop's and extension's url-helpers call it.
let devPorts;

const WRITER = 'the test bundle task';

// Every case runs with no OMEGA_*_PORT published unless it names one.
const NO_PORTS = {
  OMEGA_HOSTING_PORT: undefined,
  OMEGA_HTTPS_PORT: undefined,
  OMEGA_FUNCTIONS_PORT: undefined,
  OMEGA_AUTH_PORT: undefined,
};

describe('dev-ports', () => {
  before(() => createOmega());
  after(() => disposeOmega());

  {
    let beforeHookRun;
    const beforeHook = () => (beforeHookRun ||= Promise.resolve().then(() => (async () => {
      devPorts = await import('../../src/modules/dev-ports.js');
    })()));

    test('dev-ports: the local port chain > the baked dev.ports value answers when no env channel is published', async () => {
      await beforeHook();
      await beforeEachHook();
      withEnv(NO_PORTS, () => {
        assert.strictEqual(devPorts.localPort({ hosting: 5012 }, 'hosting'), 5012);
      });
    });

    test('dev-ports: the local port chain > the OMEGA_*_PORT env channel wins over the baked value', async () => {
      await beforeHook();
      await beforeEachHook();
      withEnv({ ...NO_PORTS, OMEGA_HOSTING_PORT: '5022' }, () => {
        assert.strictEqual(devPorts.localPort({ hosting: 5012 }, 'hosting'), 5022);
      });
    });

    test('dev-ports: the local port chain > an env value that is not a positive integer port falls through to the map', async () => {
      await beforeHook();
      await beforeEachHook();
      withEnv({ ...NO_PORTS, OMEGA_HOSTING_PORT: 'nope' }, () => {
        assert.strictEqual(devPorts.localPort({ hosting: 5012 }, 'hosting'), 5012);
      });
    });

    test('dev-ports: the local port chain > requiredPort throws naming the port and the writer the caller passed', async () => {
      await beforeHook();
      await beforeEachHook();
      withEnv(NO_PORTS, () => {
        assert.throws(() => devPorts.requiredPort(undefined, 'hosting', WRITER), { message: /dev port for `hosting`/ });
        assert.throws(() => devPorts.requiredPort({}, 'hosting', WRITER), { message: /the test bundle task/ });
      });
    });

    test('dev-ports: the local port chain > localApiUrl: a mapped https port is the mkcert proxy, over https', async () => {
      await beforeHook();
      await beforeEachHook();
      withEnv(NO_PORTS, () => {
        assert.strictEqual(devPorts.localApiUrl({ https: 5003, hosting: 5443 }, WRITER), 'https://localhost:5003');
      });
    });

    // The emulator binds 127.0.0.1, and `localhost` can resolve to ::1 in Node.
    test('dev-ports: the local port chain > localApiUrl: a mapped hosting port alone is the emulator, plain http on 127.0.0.1', async () => {
      await beforeHook();
      await beforeEachHook();
      withEnv(NO_PORTS, () => {
        assert.strictEqual(devPorts.localApiUrl({ hosting: 5012 }, WRITER), 'http://127.0.0.1:5012');
      });
    });

    test('dev-ports: the local port chain > localApiUrl: neither mapped throws naming the hosting port', async () => {
      await beforeHook();
      await beforeEachHook();
      withEnv(NO_PORTS, () => {
        assert.throws(() => devPorts.localApiUrl({}, WRITER), { message: /dev port for `hosting`/ });
      });
    });

    test('dev-ports: the local port chain > localFunctionsUrl: the functions emulator on 127.0.0.1, env port over the map', async () => {
      await beforeHook();
      await beforeEachHook();
      withEnv(NO_PORTS, () => {
        assert.strictEqual(devPorts.localFunctionsUrl({ functions: 5011 }, 'demo-app', WRITER), 'http://127.0.0.1:5011/demo-app/us-central1');
      });
      withEnv({ ...NO_PORTS, OMEGA_FUNCTIONS_PORT: '5021' }, () => {
        assert.strictEqual(devPorts.localFunctionsUrl({ functions: 5011 }, 'demo-app', WRITER), 'http://127.0.0.1:5021/demo-app/us-central1');
      });
    });

    test('dev-ports: the local port chain > localAuthEmulatorUrl: the auth emulator on 127.0.0.1, and a loud miss without it', async () => {
      await beforeHook();
      await beforeEachHook();
      withEnv(NO_PORTS, () => {
        assert.strictEqual(devPorts.localAuthEmulatorUrl({ auth: 9109 }, WRITER), 'http://127.0.0.1:9109');
        assert.throws(() => devPorts.localAuthEmulatorUrl({}, WRITER), { message: /dev port for `auth`/ });
      });
    });
  }
});
