// utils/url-helpers.js, asked through the real background instance in its worker: a
// local URL resolves its port from the OMEGA_*_PORT env it is handed, then the
// `dev.ports` block the build bakes into OMEGA_BUILD_JSON (the ONLY channel a
// browser context has), else it throws. The build's own Node process reads the same
// helpers with a process env, so that half runs here, on a plain config.

const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, before, after, applyEnv, ownEnv, changedEnvNames } = require('@omega.js/extension/test');
const { chromeMissing } = require('../../../dist/vendor/devkit/test/browser.js');
const { omegaExtension } = require('../../lib/_omega-extension.js');

const HELPERS = path.join(__dirname, '..', '..', '..', 'dist', 'utils', 'url-helpers.js');
const helpers = require(HELPERS);

const BRAND = { url: 'https://playground.omegajs.dev' };
const PAGES_BRAND = { url: 'https://ian.github.io/site' };

// A context's baked config: its environment, and the dev port map when the build baked one.
const baked = (environment, ports, rest = {}) => ({ environment, brand: BRAND, ...(ports ? { dev: { ports } } : {}), ...rest });

describe('utils/url-helpers in the worker: the env handed in, then the baked dev.ports, then a throw', { skip: chromeMissing(__dirname) }, () => {
  let extension;
  before(async () => { extension = await omegaExtension(); });
  after(() => extension?.close());

  // The API base the worker's instance answers on `config`, or what it throws.
  const apiUrl = (config, env = null) => extension.inWorker((each, handed) => {
    omega.config = each;
    try { return omega.getApiUrl(undefined, handed ? { env: handed } : undefined); } catch (error) { return { threw: error.message }; }
  }, config, env);

  test('a BUMPED baked dev.ports.hosting is the api base in testing and in development, with no process to read', async () => {
    assert.strictEqual(await extension.inWorker(() => typeof process), 'undefined');
    assert.strictEqual(await apiUrl(baked('testing', { hosting: 5012, auth: 9109 })), 'http://127.0.0.1:5012');
    assert.strictEqual(await apiUrl(baked('development', { hosting: 5012 })), 'http://127.0.0.1:5012');
  });

  test('OMEGA_HOSTING_PORT of the env handed in wins over the baked value', async () => {
    assert.strictEqual(await apiUrl(baked('testing', { hosting: 5012 }), { OMEGA_HOSTING_PORT: '5022' }), 'http://127.0.0.1:5022');
  });

  // No classic default answers: a dev build always bakes the resolved map, so
  // neither channel answering means the artifact is broken, and a guessed API
  // base would be a silent refusal or a hit on a neighbouring project's stack.
  test('neither channel → a throw naming the port and the bundle task', async () => {
    for (const environment of ['testing', 'development']) {
      const { threw } = await apiUrl(baked(environment));
      assert.match(threw, /dev port for `hosting`/);
      assert.match(threw, /bundle task/);
    }
  });

  test('a mapped https port means the mkcert proxy is up: https, not hosting, from the env and from the bake', async () => {
    assert.strictEqual(await apiUrl(baked('testing', { hosting: 5012 }), { OMEGA_HTTPS_PORT: '5003' }), 'https://localhost:5003');
    assert.strictEqual(await apiUrl(baked('testing', { https: 5003, hosting: 5443 })), 'https://localhost:5003');
  });

  // A testing build's worker hands this URL to Firebase as its auth is built.
  test('the worker\'s auth: a throw with no auth port baked, else the emulator at dev.ports.auth on 127.0.0.1', async () => {
    const emulator = (ports) => extension.inWorker((config) => {
      omega.config = config;
      const auth = new omega.auth.constructor(omega);
      try { return auth.getFirebaseAuth().emulatorConfig; } catch (error) { return { threw: error.message }; }
    }, baked('testing', ports, { cloud: { config: { apiKey: 'staged', projectId: 'demo-staged', appId: '1:2:web:3' } } }));

    assert.match((await emulator({ hosting: 5012 })).threw, /dev port for `auth`/);
    const { protocol, host, port } = await emulator({ auth: 9109 });
    assert.deepStrictEqual({ protocol, host, port }, { protocol: 'http', host: '127.0.0.1', port: 9109 });
  });

  test('production ignores every local channel: api.<brand host>', async () => {
    assert.strictEqual(await apiUrl(baked('production', { hosting: 5012 }), { OMEGA_HOSTING_PORT: '5022' }), 'https://api.playground.omegajs.dev');
  });

  test('production on a default Pages host gives the project\'s omega_api Cloud Functions address, and throws without a project id', async () => {
    const cloud = { config: { projectId: 'omegajs-playground' } };
    assert.strictEqual(await apiUrl(baked('production', null, { brand: PAGES_BRAND, cloud })), 'https://us-central1-omegajs-playground.cloudfunctions.net/omega_api');
    assert.match((await apiUrl(baked('production', null, { brand: PAGES_BRAND }))).threw, /cloud\.config\.projectId/);
  });
});

describe('utils/url-helpers in the build\'s own Node process', () => {
  const context = { config: { dev: { ports: { hosting: 5012, auth: 9109 } } } };

  test('exports the plain functions { getApiUrl, localPort, requiredPort }, no mixin', () => {
    assert.strictEqual(helpers.attachTo, undefined);
    assert.strictEqual(typeof helpers.getApiUrl, 'function');
    assert.strictEqual(typeof helpers.localPort, 'function');
    assert.strictEqual(typeof helpers.requiredPort, 'function');
  });

  test('the env handed in wins and process.env is left as it was; with none handed in, process.env answers', (t) => {
    // Only the process can hold this one: the last call is handed no env. A call
    // handed one that still read the process would answer 5044.
    t.after(applyEnv({ OMEGA_HOSTING_PORT: '5044', OMEGA_HTTPS_PORT: undefined }));
    const before = { ...process.env };

    assert.strictEqual(helpers.getApiUrl(context, 'testing', { env: ownEnv({ OMEGA_HOSTING_PORT: '5022' }) }), 'http://127.0.0.1:5022');
    assert.strictEqual(helpers.getAuthEmulatorUrl(context, { env: ownEnv({ OMEGA_AUTH_PORT: '9119' }) }), 'http://127.0.0.1:9119');
    assert.strictEqual(helpers.getApiUrl(context, 'testing'), 'http://127.0.0.1:5044');

    assert.deepStrictEqual(changedEnvNames(before), []);
  });

  // The rule is the client's, whose site-page suite holds it: here, that this surface names its own writer
  test('getWebsiteUrl: a local run with no website baked throws, naming the port and the extension\'s bundle task', () => {
    assert.throws(
      () => helpers.getWebsiteUrl({ config: { brand: BRAND } }, 'development', { env: ownEnv(['OMEGA_WEBSITE_PORT']) }),
      { message: /dev port for `website`[^]*@omega\.js\/extension's bundle task/ },
    );
  });

  // No copy of the classic numbers lives in this module: they are defined once,
  // in @omega.js/config, and reach a browser context only through the map the
  // bundle task bakes.
  test('no classic constants live in this module', () => {
    const source = require('fs').readFileSync(HELPERS, 'utf8');
    const code = source.split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');
    for (const classic of ['4000', '5001', '5002', '9099']) {
      assert.strictEqual(code.includes(classic), false);
    }
  });
});
