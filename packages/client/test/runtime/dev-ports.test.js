const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, before, applyEnv, bundledModule } = require('../lib/door.js');

// modules/dev-ports.js is the ONE home of the local port chain: the
// OMEGA_*_PORT env channel first, then the `dev.ports` map the caller was given,
// then a loud miss. The Omega class and desktop's and extension's url-helpers call it.
let devPorts;

const WRITER = 'the test bundle task';

// This process publishes a port for every name the cases read, so a read that
// misses the env it was handed answers one of these.
applyEnv({
  OMEGA_HOSTING_PORT: '5032',
  OMEGA_HTTPS_PORT: '5033',
  OMEGA_FUNCTIONS_PORT: '5031',
  OMEGA_AUTH_PORT: '5039',
});

// An env with no OMEGA_*_PORT published.
const NO_PORTS = { env: {} };

describe('dev-ports', () => {
  before(async () => {
    devPorts = await import('../../src/modules/dev-ports.js');
  });

  test('dev-ports: the local port chain > the baked dev.ports value answers when no env channel is published', () => {
    assert.strictEqual(devPorts.localPort({ hosting: 5012 }, 'hosting', NO_PORTS), 5012);
  });

  test('dev-ports: the local port chain > the OMEGA_*_PORT env channel wins over the baked value', () => {
    assert.strictEqual(devPorts.localPort({ hosting: 5012 }, 'hosting', { env: { OMEGA_HOSTING_PORT: '5022' } }), 5022);
  });

  test('dev-ports: the local port chain > with no env the process is the env channel', () => {
    assert.strictEqual(devPorts.localPort({ hosting: 5012 }, 'hosting'), 5032);
  });

  test('dev-ports: the local port chain > in a browser bundle, where there is no process, the baked ports answer', async (t) => {
    const page = await bundledModule(t, path.join(__dirname, '..', '..', 'src', 'modules', 'dev-ports.js'), path.join(__dirname, '..', '..'));

    assert.strictEqual(page.localPort({ hosting: 5012 }, 'hosting'), 5012);
    assert.strictEqual(page.requiredPort({ hosting: 5012 }, 'hosting', WRITER), 5012);
    assert.strictEqual(page.localApiUrl({ hosting: 5012 }, WRITER), 'http://127.0.0.1:5012');
    assert.strictEqual(page.localFunctionsUrl({ functions: 5011 }, 'demo-app', WRITER), 'http://127.0.0.1:5011/demo-app/us-central1');
    assert.strictEqual(page.localAuthEmulatorUrl({ auth: 9109 }, WRITER), 'http://127.0.0.1:9109');
  });

  test('dev-ports: the local port chain > an env value that is not a positive integer port falls through to the map', () => {
    assert.strictEqual(devPorts.localPort({ hosting: 5012 }, 'hosting', { env: { OMEGA_HOSTING_PORT: 'nope' } }), 5012);
  });

  test('dev-ports: the local port chain > requiredPort throws naming the port and the writer the caller passed', () => {
    assert.throws(() => devPorts.requiredPort(undefined, 'hosting', WRITER, NO_PORTS), { message: /dev port for `hosting`/ });
    assert.throws(() => devPorts.requiredPort({}, 'hosting', WRITER, NO_PORTS), { message: /the test bundle task/ });
  });

  test('dev-ports: the local port chain > localApiUrl: a mapped https port is the mkcert proxy, over https', () => {
    assert.strictEqual(devPorts.localApiUrl({ https: 5003, hosting: 5443 }, WRITER, NO_PORTS), 'https://localhost:5003');
  });

  // The emulator binds 127.0.0.1, and `localhost` can resolve to ::1 in Node.
  test('dev-ports: the local port chain > localApiUrl: a mapped hosting port alone is the emulator, plain http on 127.0.0.1', () => {
    assert.strictEqual(devPorts.localApiUrl({ hosting: 5012 }, WRITER, NO_PORTS), 'http://127.0.0.1:5012');
  });

  test('dev-ports: the local port chain > localApiUrl: neither mapped throws naming the hosting port', () => {
    assert.throws(() => devPorts.localApiUrl({}, WRITER, NO_PORTS), { message: /dev port for `hosting`/ });
  });

  test('dev-ports: the local port chain > localFunctionsUrl: the functions emulator on 127.0.0.1, env port over the map', () => {
    assert.strictEqual(devPorts.localFunctionsUrl({ functions: 5011 }, 'demo-app', WRITER, NO_PORTS), 'http://127.0.0.1:5011/demo-app/us-central1');
    assert.strictEqual(devPorts.localFunctionsUrl({ functions: 5011 }, 'demo-app', WRITER, { env: { OMEGA_FUNCTIONS_PORT: '5021' } }), 'http://127.0.0.1:5021/demo-app/us-central1');
  });

  test('dev-ports: the local port chain > localAuthEmulatorUrl: the auth emulator on 127.0.0.1, and a loud miss without it', () => {
    assert.strictEqual(devPorts.localAuthEmulatorUrl({ auth: 9109 }, WRITER, NO_PORTS), 'http://127.0.0.1:9109');
    assert.throws(() => devPorts.localAuthEmulatorUrl({}, WRITER, NO_PORTS), { message: /dev port for `auth`/ });
  });
});
