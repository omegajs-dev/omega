// Build-layer test for utils/url-helpers.js: getApiUrl() resolves the LOCAL
// hosting port from every channel a context can have, in precedence order: the
// OMEGA_*_PORT env vars (build-time Node + the test harness), then the `dev.ports`
// block the build bakes into OMEGA_BUILD_JSON (the ONLY channel a browser context
// has), else a throw.

const path = require('path');

const HELPERS = path.join(__dirname, '..', '..', 'dist', 'utils', 'url-helpers.js');
const helpers = require(HELPERS);
const assert = require('node:assert/strict');
const { describe, test, steps, withEnv } = require('@omega.js/extension/test');

// The shape getApiUrl() sees at runtime: a context `Omega` carrying the parsed
// baked config plus its getEnvironment().
function fakeOmega(environment, ports) {
  return {
    getEnvironment: () => environment,
    config: {
      brand: { url: 'https://playground.omegajs.dev' },
      ...(ports ? { dev: { ports } } : {}),
    },
  };
}

// Neither env channel published: the state every browser context is in.
const NO_ENV = { OMEGA_HOSTING_PORT: undefined, OMEGA_HTTPS_PORT: undefined };

describe('utils/url-helpers: getApiUrl resolves env, then the baked dev.ports, then throws', () => {
  const step = steps();

  test('exports the plain functions { getApiUrl, localPort, requiredPort }, no mixin', step(() => {
    assert.strictEqual(helpers.attachTo, undefined);
    assert.strictEqual(typeof helpers.getApiUrl, 'function');
    assert.strictEqual(typeof helpers.localPort, 'function');
    assert.strictEqual(typeof helpers.requiredPort, 'function');
  }));

  test('a BUMPED baked dev.ports.hosting is the api base in testing', step(() => {
    withEnv(NO_ENV, () => {
      const omega = fakeOmega('testing', { hosting: 5012, auth: 9109 });
      assert.strictEqual(helpers.getApiUrl(omega), 'http://127.0.0.1:5012');
    });
  }));

  test('a BUMPED baked dev.ports.hosting is the api base in development too', step(() => {
    withEnv(NO_ENV, () => {
      const omega = fakeOmega('development', { hosting: 5012 });
      assert.strictEqual(helpers.getApiUrl(omega), 'http://127.0.0.1:5012');
    });
  }));

  test('OMEGA_HOSTING_PORT wins over the baked value', step(() => {
    withEnv({ ...NO_ENV, OMEGA_HOSTING_PORT: '5022' }, () => {
      const omega = fakeOmega('testing', { hosting: 5012 });
      assert.strictEqual(helpers.getApiUrl(omega), 'http://127.0.0.1:5022');
    });
  }));

  // No classic default answers: a dev build always bakes the resolved map, so
  // neither channel answering means the artifact is broken, and a guessed API
  // base would be a silent refusal or a hit on a neighbouring project's stack.
  test('neither channel → a throw naming the port and the bundle task', step(() => {
    withEnv(NO_ENV, () => {
      for (const environment of ['testing', 'development']) {
        assert.throws(() => helpers.getApiUrl(fakeOmega(environment)), { message: /dev port for `hosting`/ });
        assert.throws(() => helpers.getApiUrl(fakeOmega(environment)), { message: /bundle task/ });
      }
    });
  }));

  // No copy of the classic numbers lives in this module: they are defined once,
  // in @omega.js/config, and reach a browser context only through the map the
  // bundle task bakes.
  test('no classic constants live in this module (#834)', step(() => {
    const source = require('fs').readFileSync(HELPERS, 'utf8');
    const code = source.split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');
    for (const classic of ['4000', '5001', '5002', '9099']) {
      assert.strictEqual(code.includes(classic), false);
    }
  }));

  test('OMEGA_HTTPS_PORT means the mkcert proxy is up: https, not hosting', step(() => {
    withEnv({ ...NO_ENV, OMEGA_HTTPS_PORT: '5003' }, () => {
      const omega = fakeOmega('testing', { hosting: 5012 });
      assert.strictEqual(helpers.getApiUrl(omega), 'https://localhost:5003');
    });
  }));

  test('a baked dev.ports.https does the same for a browser context', step(() => {
    withEnv(NO_ENV, () => {
      const omega = fakeOmega('testing', { https: 5003, hosting: 5443 });
      assert.strictEqual(helpers.getApiUrl(omega), 'https://localhost:5003');
    });
  }));

  // background-auth.js connects a testing run's auth to this URL.
  test('getAuthEmulatorUrl: env, then the baked dev.ports.auth, on 127.0.0.1, else a throw', step(() => {
    withEnv({ ...NO_ENV, OMEGA_AUTH_PORT: undefined }, () => {
      assert.strictEqual(helpers.getAuthEmulatorUrl(fakeOmega('testing', { auth: 9109 })), 'http://127.0.0.1:9109');
      assert.throws(() => helpers.getAuthEmulatorUrl(fakeOmega('testing')), { message: /dev port for `auth`/ });
    });
    withEnv({ ...NO_ENV, OMEGA_AUTH_PORT: '9119' }, () => {
      assert.strictEqual(helpers.getAuthEmulatorUrl(fakeOmega('testing', { auth: 9109 })), 'http://127.0.0.1:9119');
    });
  }));

  test('production ignores every local channel: api.<brand host>', step(() => {
    withEnv({ ...NO_ENV, OMEGA_HOSTING_PORT: '5022' }, () => {
      const omega = fakeOmega('production', { hosting: 5012 });
      assert.strictEqual(helpers.getApiUrl(omega), 'https://api.playground.omegajs.dev');
    });
  }));

  test('production on a default Pages host gives the project\'s omega_api Cloud Functions address', step(() => {
    withEnv(NO_ENV, () => {
      const omega = fakeOmega('production');
      omega.config.brand.url = 'https://ian.github.io/site';
      omega.config.cloud = { config: { projectId: 'omegajs-playground' } };
      assert.strictEqual(helpers.getApiUrl(omega), 'https://us-central1-omegajs-playground.cloudfunctions.net/omega_api');
    });
  }));

  test('production on a default Pages host with no project id throws naming cloud.config.projectId', step(() => {
    withEnv(NO_ENV, () => {
      const omega = fakeOmega('production');
      omega.config.brand.url = 'https://ian.github.io/site';
      delete omega.config.cloud;
      assert.throws(() => helpers.getApiUrl(omega), { message: /cloud\.config\.projectId/ });
    });
  }));
});
