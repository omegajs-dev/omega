// Build-layer test for utils/url-helpers.js: every LOCAL helper resolves its
// port from the OMEGA_*_PORT env var, then the `dev.ports` map the bundle baked
// (a packaged main process has no parent env), then throws. getWebsiteUrl
// answers a whole ORIGIN: the baked `dev.origin` first, else a port over https.
// The last case pins the auth emulator URL lib/auth.js connects a testing run to.

const path = require('path');

const helpers = require(path.join(__dirname, '..', '..', 'dist', 'utils', 'url-helpers.js'));
const assert = require('node:assert/strict');
const { describe, test, withEnv } = require('@omega.js/desktop/test');

// The shape the helpers see at runtime: an omega instance carrying the resolved config
// (OMEGA_BUILD_JSON.config, `dev` block and all) plus mode-helpers' getEnvironment().
function fakeOmega(environment, ports, origin) {
  return {
    getEnvironment: () => environment,
    isTesting: () => environment === 'testing',
    config: {
      brand: { id: 'demo', url: 'https://playground.omegajs.dev' },
      cloud: { config: { projectId: 'demo-app' } },
      ...(ports || origin
        ? { dev: { ...(ports ? { ports } : {}), ...(origin ? { origin } : {}) } }
        : {}),
    },
  };
}

// No env channel published: the state a packaged main process is in.
const NO_ENV = {
  OMEGA_HOSTING_PORT: undefined,
  OMEGA_HTTPS_PORT: undefined,
  OMEGA_FUNCTIONS_PORT: undefined,
  OMEGA_WEBSITE_PORT: undefined,
};

describe('utils/url-helpers: every local helper resolves env, then the baked dev.ports, then throws', () => {
  // independent tests; run all even on failure

  // Plain functions the `Omega` classes call with themselves as `context`:
  // no mixin onto a constructor any more
  test('exports { getApiUrl, localPort, requiredPort } and no attachTo', () => {
    assert.strictEqual(helpers.attachTo, undefined);
    assert.strictEqual(typeof helpers.getApiUrl, 'function');
    assert.strictEqual(typeof helpers.localPort, 'function');
    assert.strictEqual(typeof helpers.requiredPort, 'function');
  });

  test('a BUMPED baked dev.ports.hosting is the api base in testing', () => {
    withEnv(NO_ENV, () => {
      const omega = fakeOmega('testing', { hosting: 5012, auth: 9109 });
      assert.strictEqual(helpers.getApiUrl(omega), 'http://127.0.0.1:5012');
    });
  });

  test('a BUMPED baked dev.ports.hosting is the api base in development too', () => {
    withEnv(NO_ENV, () => {
      const omega = fakeOmega('development', { hosting: 5012 });
      assert.strictEqual(helpers.getApiUrl(omega), 'http://127.0.0.1:5012');
    });
  });

  test('OMEGA_HOSTING_PORT wins over the baked value', () => {
    withEnv({ ...NO_ENV, OMEGA_HOSTING_PORT: '5022' }, () => {
      const omega = fakeOmega('testing', { hosting: 5012 });
      assert.strictEqual(helpers.getApiUrl(omega), 'http://127.0.0.1:5022');
    });
  });

  // No classic port answers here: a dev build always bakes the resolved map,
  // so neither channel answering means the artifact is broken, and a wrong API
  // base is a silent connection refusal or a hit on a neighbouring project's
  // stack.
  test('neither channel → a throw naming the port and the bundle task', () => {
    withEnv(NO_ENV, () => {
      for (const environment of ['testing', 'development']) {
        assert.throws(() => helpers.getApiUrl(fakeOmega(environment)), { message: /dev port for `hosting`/ });
        assert.throws(() => helpers.getApiUrl(fakeOmega(environment)), { message: /bundle task/ });
      }
    });
  });

  test('OMEGA_HTTPS_PORT means the mkcert proxy is up: https, not hosting', () => {
    withEnv({ ...NO_ENV, OMEGA_HTTPS_PORT: '5003' }, () => {
      const omega = fakeOmega('testing', { hosting: 5012 });
      assert.strictEqual(helpers.getApiUrl(omega), 'https://localhost:5003');
    });
  });

  test('a baked dev.ports.https does the same with no env published', () => {
    withEnv(NO_ENV, () => {
      const omega = fakeOmega('testing', { https: 5003, hosting: 5443 });
      assert.strictEqual(helpers.getApiUrl(omega), 'https://localhost:5003');
    });
  });

  test('production ignores every local channel, giving api.<brand host>', () => {
    withEnv({ ...NO_ENV, OMEGA_HOSTING_PORT: '5022' }, () => {
      const omega = fakeOmega('production', { hosting: 5012 });
      assert.strictEqual(helpers.getApiUrl(omega), 'https://api.playground.omegajs.dev');
    });
  });

  test('production on a default Pages host gives the project\'s omega_api Cloud Functions address', () => {
    withEnv(NO_ENV, () => {
      const omega = fakeOmega('production');
      omega.config.brand.url = 'https://ian.github.io/site';
      assert.strictEqual(helpers.getApiUrl(omega), 'https://us-central1-demo-app.cloudfunctions.net/omega_api');
    });
  });

  test('production on a default Pages host with no project id throws naming cloud.config.projectId', () => {
    withEnv(NO_ENV, () => {
      const omega = fakeOmega('production');
      omega.config.brand.url = 'https://ian.github.io/site';
      delete omega.config.cloud;
      assert.throws(() => helpers.getApiUrl(omega), { message: /cloud\.config\.projectId/ });
    });
  });

  test('getFunctionsUrl: a BUMPED baked dev.ports.functions is the functions base', () => {
    withEnv(NO_ENV, () => {
      const omega = fakeOmega('development', { functions: 5011 });
      assert.strictEqual(helpers.getFunctionsUrl(omega), 'http://127.0.0.1:5011/demo-app/us-central1');
    });
  });

  test('getFunctionsUrl: OMEGA_FUNCTIONS_PORT wins over the baked value', () => {
    withEnv({ ...NO_ENV, OMEGA_FUNCTIONS_PORT: '5021' }, () => {
      const omega = fakeOmega('testing', { functions: 5011 });
      assert.strictEqual(helpers.getFunctionsUrl(omega), 'http://127.0.0.1:5021/demo-app/us-central1');
    });
  });

  test('getFunctionsUrl: neither channel → a throw naming the port (#834)', () => {
    withEnv(NO_ENV, () => {
      assert.throws(() => helpers.getFunctionsUrl(fakeOmega('development')), { message: /dev port for `functions`/ });
    });
  });

  test('getFunctionsUrl: production ignores every local channel', () => {
    withEnv({ ...NO_ENV, OMEGA_FUNCTIONS_PORT: '5021' }, () => {
      const omega = fakeOmega('production', { functions: 5011 });
      assert.strictEqual(helpers.getFunctionsUrl(omega), 'https://us-central1-demo-app.cloudfunctions.net');
    });
  });

  test('getWebsiteUrl: a BUMPED baked dev.ports.website is the website base', () => {
    withEnv(NO_ENV, () => {
      const omega = fakeOmega('development', { website: 4001 });
      assert.strictEqual(helpers.getWebsiteUrl(omega), 'https://localhost:4001');
    });
  });

  test('getWebsiteUrl: OMEGA_WEBSITE_PORT wins over the baked value', () => {
    withEnv({ ...NO_ENV, OMEGA_WEBSITE_PORT: '4002' }, () => {
      const omega = fakeOmega('testing', { website: 4001 });
      assert.strictEqual(helpers.getWebsiteUrl(omega), 'https://localhost:4002');
    });
  });

  test('getWebsiteUrl: neither channel → a throw naming the port (#834)', () => {
    withEnv(NO_ENV, () => {
      assert.throws(() => helpers.getWebsiteUrl(fakeOmega('development')), { message: /dev port for `website`/ });
    });
  });

  // The whole fact beats a port: `dev.origin` is what the live website
  // published (scheme, host AND port), so a port on an assumed scheme never
  // overrides it.
  test('getWebsiteUrl: a baked dev.origin wins over OMEGA_WEBSITE_PORT', () => {
    withEnv({ ...NO_ENV, OMEGA_WEBSITE_PORT: '4002' }, () => {
      const omega = fakeOmega('development', { website: 4001 }, 'https://localhost:4123');
      assert.strictEqual(helpers.getWebsiteUrl(omega), 'https://localhost:4123');
    });
  });

  test('getWebsiteUrl: OMEGA_WEBSITE_PORT with no baked origin composes over https', () => {
    withEnv({ ...NO_ENV, OMEGA_WEBSITE_PORT: '4321' }, () => {
      assert.strictEqual(helpers.getWebsiteUrl(fakeOmega('development')), 'https://localhost:4321');
    });
  });

  // The classic numbers live ONLY in @omega.js/config: the bundle task bakes
  // them into the artifact as the floor of the resolved map, and this module
  // reads that map. A copy here would be a second home that drifts.
  test('no classic constants live in this module (#834)', () => {
    assert.strictEqual(helpers.CLASSIC_DEV_ORIGIN, undefined);
    const source = require('fs').readFileSync(require.resolve('../../dist/utils/url-helpers.js'), 'utf8');
    const code = source.split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');
    for (const classic of ['4000', '5001', '5002', '9099']) {
      assert.ok(!code.includes(classic), `expected ${JSON.stringify(code)} not to include ${JSON.stringify(classic)}`);
    }
  });

  // getAuthUrl builds both hops off getWebsiteUrl, so the scheme fix reaches
  // the sign-in round trip by construction.
  test('getAuthUrl: dev builds /signin and /token on the https dev origin', () => {
    withEnv(NO_ENV, () => {
      const omega = fakeOmega('development', { website: 4000 });
      const url = new URL(helpers.getAuthUrl(omega));
      assert.strictEqual(url.origin, 'https://localhost:4000');
      assert.strictEqual(url.pathname, '/signin');
      const tokenUrl = new URL(url.searchParams.get('returnUrl'));
      assert.strictEqual(tokenUrl.origin, 'https://localhost:4000');
      assert.strictEqual(tokenUrl.pathname, '/token');
      assert.strictEqual(tokenUrl.searchParams.get('returnUrl'), 'demo://auth/token');
    });
  });

  test('getWebsiteUrl: production ignores every local channel', () => {
    withEnv({ ...NO_ENV, OMEGA_WEBSITE_PORT: '4002' }, () => {
      const omega = fakeOmega('production', { website: 4001 });
      assert.strictEqual(helpers.getWebsiteUrl(omega), 'https://playground.omegajs.dev');
    });
  });

  // lib/auth.js connects a TESTING run's auth to this URL: env, then the
  // baked map, then a throw, on 127.0.0.1 like every plain-http emulator.
  test('getAuthEmulatorUrl: the auth emulator rides the same chain (lib/auth.js)', () => {
    withEnv({ OMEGA_AUTH_PORT: undefined }, () => {
      assert.strictEqual(helpers.getAuthEmulatorUrl(fakeOmega('testing', { auth: 9109 })), 'http://127.0.0.1:9109');
      assert.throws(() => helpers.getAuthEmulatorUrl(fakeOmega('testing')), { message: /dev port for `auth`/ });
      assert.throws(() => helpers.getAuthEmulatorUrl(fakeOmega('testing')), { message: /bundle task/ });
    });
    withEnv({ OMEGA_AUTH_PORT: '9119' }, () => {
      assert.strictEqual(helpers.getAuthEmulatorUrl(fakeOmega('testing', { auth: 9109 })), 'http://127.0.0.1:9119');
    });
  });
});
