const assert = require('node:assert/strict');
const { describe, test, silenceConsole, clientPage, PAGE_CONFIG } = require('../lib/door.js');

// A development page on localhost: the host its return addresses are read against.
const url = 'http://localhost:3000/test';

// A brand's Firebase project, named and not booted.
const MY_PROJECT = { config: { projectId: 'my-project' } };

// What isValidRedirectUrl answers for each address, by address.
const redirectsOf = (call, ...addresses) => call(({ omega }, asked) => (
  Object.fromEntries(asked.map((address) => [address, omega.isValidRedirectUrl(address)]))
), addresses);

// Boot the page's instance again, on another config.
const boot = (call, config) => call(async ({ omega }, given) => { await omega.initialize(given); }, config);

const apiUrl = (call, ...args) => call(({ omega }, ...given) => omega.getApiUrl(...given), ...args);
const functionsUrl = (call, ...args) => call(({ omega }, ...given) => omega.getFunctionsUrl(...given), ...args);

describe('omega', () => {
  test('The package export > exports the Omega class and no instance', async () => {
    const mod = await import('../../src/index.js');

    assert.strictEqual(typeof mod.default, 'function', 'the default export is the class');
    assert.strictEqual(typeof mod.default.prototype.initialize, 'function', 'whose prototype carries initialize');
    assert.strictEqual(mod.default, mod.Omega, 'the named export is the same class');
    assert.deepStrictEqual(Object.keys(mod).sort(), ['Omega', 'default'], 'nothing else rides the entry, no instance');
  });

  test('omega.ready > rejects with the error initialize() rethrows', async (t) => {
    const { Omega } = await import('../../src/index.js');
    const omega = new Omega();
    silenceConsole(t);

    // A bridge with no event() is a broken host: initialize() raises
    await assert.rejects(omega.initialize({ ...PAGE_CONFIG, analyticsBridge: {} }), { message: /carries no event\(\)/ });
    await assert.rejects(omega.ready, { message: /carries no event\(\)/ }, 'a consumer awaiting ready sees the same error');
  });

  // The same four calls every other OMEGA target answers, from the same
  // module. The three checks DERIVE from getEnvironment(), so exactly one is
  // true in each lane and isProduction() is a real positive check.
  test('Omega methods > the full environment surface, derived from the ONE baked input', async () => {
    const { call } = await clientPage();

    for (const name of ['development', 'testing', 'production']) {
      await boot(call, { ...PAGE_CONFIG, environment: name });
      const seen = await call(({ omega }) => ({
        environment: omega.getEnvironment(),
        development: omega.isDevelopment(),
        testing: omega.isTesting(),
        production: omega.isProduction(),
      }));
      assert.deepStrictEqual(seen, {
        environment: name,
        development: name === 'development',
        testing: name === 'testing',
        production: name === 'production',
      });
    }
  });

  test('Omega methods > should validate path-relative and absolute redirect URLs against the page origin', async () => {
    const { call } = await clientPage({ url, config: PAGE_CONFIG });
    assert.deepStrictEqual(await redirectsOf(
      call,
      '/pricing', '/dashboard/account?tab=billing', 'http://localhost:3000/page',
      'https://evil.com/pricing', 'http://evil.com', '//evil.com/pricing', 'not-a-url',
    ), {
      '/pricing': true,
      '/dashboard/account?tab=billing': true,
      // Absolute same-host keeps working, cross-host stays rejected in both forms
      'http://localhost:3000/page': true,
      'https://evil.com/pricing': false,
      'http://evil.com': false,
      '//evil.com/pricing': false,
      'not-a-url': false,
    });
  });

  test('Omega methods > should allow redirect URLs for configured hosts', async () => {
    const { call } = await clientPage({ url, config: { ...PAGE_CONFIG, validRedirectHosts: ['trusted.com'] } });
    assert.deepStrictEqual(await redirectsOf(call, 'http://trusted.com/callback'), { 'http://trusted.com/callback': true });
  });

  test('Omega methods > should allow loopback redirect URLs on any port when site runs in development', async () => {
    const { call } = await clientPage({ url, config: { ...PAGE_CONFIG, environment: 'development' } });
    assert.deepStrictEqual(await redirectsOf(
      call,
      'http://127.0.0.1:49152/auth/token?state=abc', 'http://localhost:49152/auth/token', 'http://[::1]:49152/auth/token',
    ), {
      'http://127.0.0.1:49152/auth/token?state=abc': true,
      'http://localhost:49152/auth/token': true,
      'http://[::1]:49152/auth/token': true,
    });
  });

  test('Omega methods > should reject loopback redirect URLs on foreign ports in production', async () => {
    const { call } = await clientPage({ url, config: { ...PAGE_CONFIG, environment: 'production' } });
    assert.deepStrictEqual(await redirectsOf(call, 'http://127.0.0.1:49152/auth/token', 'http://localhost:3000/page'), {
      'http://127.0.0.1:49152/auth/token': false,
      // Same-host loopback still passes via the host check, not the dev branch
      'http://localhost:3000/page': true,
    });
  });

  // The live site of a brand whose app answers `myapp://`.
  const brandSite = () => clientPage({
    url: 'https://brand.test/signin', config: { ...PAGE_CONFIG, environment: 'production', brand: { id: 'myapp' } },
  });

  test('Omega methods > should take the brand\'s own app address and no other scheme, nor an address nobody can read', async () => {
    const { call } = await brandSite();
    assert.deepStrictEqual(await redirectsOf(
      call,
      'myapp://auth/token', 'another-app://auth/token', 'javascript://brand.test/%0aalert(1)', 'https://',
    ), {
      'myapp://auth/token': true,
      'another-app://auth/token': false,
      'javascript://brand.test/%0aalert(1)': false,
      'https://': false,
    });
  });

  test('Omega methods > should judge a redirect URL by the host the browser opens, whatever it looks like', async () => {
    const { call } = await brandSite();
    assert.deepStrictEqual(await redirectsOf(call, 'https://brand.test%2f@other.test/x', '/\\other.test/x'), {
      'https://brand.test%2f@other.test/x': false,
      '/\\other.test/x': false,
    });
  });

  test('Omega methods > should take an address of the site whose query holds a bare %', async () => {
    const { call } = await brandSite();
    assert.deepStrictEqual(await redirectsOf(call, 'https://brand.test/search?q=50%'), { 'https://brand.test/search?q=50%': true });
  });

  test('Omega methods > should return the Functions URL of production, of development, and of the environment asked for', async () => {
    const { call } = await clientPage({ config: { ...PAGE_CONFIG, cloud: MY_PROJECT } });
    assert.strictEqual(await functionsUrl(call), 'https://us-central1-my-project.cloudfunctions.net');

    // The resolved map is the only source of a dev port: a real dev
    // build always bakes one, so a test that wants a number states one.
    const dev = { ports: { functions: 5001 } };
    await boot(call, { ...PAGE_CONFIG, environment: 'development', cloud: MY_PROJECT, dev });
    assert.strictEqual(await functionsUrl(call), 'http://127.0.0.1:5001/my-project/us-central1');

    await boot(call, { ...PAGE_CONFIG, environment: 'production', cloud: MY_PROJECT, dev });
    assert.strictEqual(await functionsUrl(call, 'development'), 'http://127.0.0.1:5001/my-project/us-central1');
  });

  test('Omega methods > a testing run talks to the local stack only when it was handed a dev port map', async () => {
    const { call } = await clientPage();
    const seen = async (config) => {
      await boot(call, { ...PAGE_CONFIG, cloud: MY_PROJECT, ...config });
      return call(({ omega }) => omega._localStack());
    };
    const dev = { ports: { functions: 5001 } };

    // A testing page with no map has no local stack to reach: live, as before.
    assert.strictEqual(await seen({}), false);
    assert.strictEqual(await functionsUrl(call), 'https://us-central1-my-project.cloudfunctions.net');

    // The desktop boot lane and the extension's emulator run bake one: local.
    assert.strictEqual(await seen({ dev }), true);
    assert.strictEqual(await functionsUrl(call), 'http://127.0.0.1:5001/my-project/us-central1');

    // Development is local with or without the question; production never is.
    assert.strictEqual(await seen({ environment: 'development' }), true);
    assert.strictEqual(await seen({ environment: 'production', dev }), false);
    assert.strictEqual(await functionsUrl(call), 'https://us-central1-my-project.cloudfunctions.net');
  });

  test('Omega methods > should throw when getFunctionsUrl called without projectId', async () => {
    const { call } = await clientPage({ config: PAGE_CONFIG });
    await assert.rejects(functionsUrl(call), { message: /project ID/i });
  });

  test('Omega methods > should return API URL for development', async () => {
    const { call } = await clientPage({ config: { ...PAGE_CONFIG, environment: 'development', dev: { ports: { https: 5002 } } } });
    assert.strictEqual(await apiUrl(call), 'https://localhost:5002');
  });

  test('Omega methods > should derive the production API URL from brand.url, never authDomain', async () => {
    const { call } = await clientPage({
      config: {
        ...PAGE_CONFIG,
        brand: { ...PAGE_CONFIG.brand, url: 'https://playground.omegajs.dev' },
        // authDomain is an auth-only concern (the brand host, with /__/auth/*
        // self-hosted at build time): the API base never derives from it.
        cloud: { config: { authDomain: 'example.firebaseapp.com' } },
      },
    });
    assert.strictEqual(await apiUrl(call), 'https://api.playground.omegajs.dev');
  });

  test('Omega methods > a brand on a default Pages host reaches its API at the project\'s Cloud Functions address', async () => {
    const { call } = await clientPage({
      config: {
        ...PAGE_CONFIG,
        brand: { ...PAGE_CONFIG.brand, url: 'https://ian.github.io/site' },
        cloud: { config: { projectId: 'omegajs-playground' } },
      },
    });
    assert.strictEqual(await apiUrl(call), 'https://us-central1-omegajs-playground.cloudfunctions.net/omega_api');
  });

  test('Omega methods > a brand on a default Pages host with no project id has no API address and says which key is missing', async () => {
    const { call } = await clientPage({ config: { ...PAGE_CONFIG, brand: { ...PAGE_CONFIG.brand, url: 'https://ian.github.io/site' } } });
    await assert.rejects(apiUrl(call), { message: /cloud\.config\.projectId/ });
  });

  // A brand and its Pages-hosted company, each with its own Firebase project.
  test('Omega methods > the company\'s url on a default Pages host reaches the company project\'s address, and any other url there has none', async () => {
    const company = 'https://parentco.github.io/parentco-web';
    const { call } = await clientPage({
      config: {
        ...PAGE_CONFIG,
        brand: { ...PAGE_CONFIG.brand, url: 'https://ian.github.io/site' },
        cloud: { config: { projectId: 'own-project' } },
        company: { id: 'parentco', name: 'ParentCo', url: company, images: {}, cloud: { config: { projectId: 'parentco-prod' } } },
      },
    });
    assert.strictEqual(await apiUrl(call, null, company), 'https://us-central1-parentco-prod.cloudfunctions.net/omega_api');
    await assert.rejects(apiUrl(call, null, 'https://stranger.github.io/elsewhere'), { message: /cloud\.config\.projectId/ });
  });

  for (const [named, backend, pings] of [['goes out to the backend of a brand that has one', true, 1], ['is not sent on a brand with none', false, 0]]) {
    test(`omega.request > a wakeup ping ${named}`, async () => {
      const { call, requests } = await clientPage({
        routes: { '/omega/health': { json: {} }, '/after': { json: {} } },
        config: { ...PAGE_CONFIG, backend, brand: { ...PAGE_CONFIG.brand, url: 'https://playground.omegajs.dev' } },
      });

      // The page's own request goes last, so its answer says a ping before it is in
      await call(async ({ omega }) => {
        await omega.request('/omega/health', { wakeup: true });
        await fetch('/after');
      });

      assert.strictEqual(requests('/omega/health').length, pings);
    });
  }

  // Every module is a plain PROPERTY of the instance. A leftover zero-arg
  // accessor (`auth()`) would be a function here, so it fails loudly.
  test('Module properties > exposes every module as a built object, never a method, and keeps request() one', async () => {
    const modules = [
      'storage', 'utilities', 'analytics', 'auth', 'bindings', 'firestore',
      'notifications', 'serviceWorker', 'sentry', 'device', 'verts', 'dom',
      'triggers', 'icons', 'motion',
    ];
    const { call } = await clientPage({ config: PAGE_CONFIG });
    const kinds = await call(({ omega }, names) => (
      Object.fromEntries(names.map((name) => [name, omega[name] === null ? 'null' : typeof omega[name]]))
    ), [...modules, 'request']);

    assert.deepStrictEqual(kinds, { ...Object.fromEntries(modules.map((name) => [name, 'object'])), request: 'function' });
  });

  test('omega.ready > is a promise that resolves to the instance once initialize() settles', async () => {
    const { call } = await clientPage();
    const seen = await call(async ({ omega }, config) => {
      const before = omega.ready instanceof Promise;
      const returned = await omega.initialize(config);
      return { before, returned: returned === omega, resolved: await omega.ready === omega };
    }, PAGE_CONFIG);
    assert.deepStrictEqual(seen, { before: true, returned: true, resolved: true });
  });

  test('Dev ports > should read dev.ports from the baked chrome, which WINS over the runtime channel that only fills what it omits', async () => {
    const { call } = await clientPage({
      config: { ...PAGE_CONFIG, environment: 'development', cloud: MY_PROJECT, dev: { ports: { functions: 5003, hosting: 5004 } } },
    });
    const urls = async () => [await functionsUrl(call), await apiUrl(call)];
    const baked = ['http://127.0.0.1:5003/my-project/us-central1', 'http://127.0.0.1:5004'];
    assert.deepStrictEqual(await urls(), baked);

    // The chrome is written per render by the dev server that served this page
    // (a driver's injected map is a fallback for pages that carry none), and
    // must never be able to mask a wrong (or right) baked map
    const auth = await call(({ omega }) => {
      window.__OMEGA_DEV_PORTS__ = { functions: 5103, hosting: 5104, auth: 9199 };
      return omega._devPort('auth');
    });
    assert.deepStrictEqual(await urls(), baked);
    assert.strictEqual(auth, 9199, 'a key the chrome omits still comes from the runtime channel');
  });

  test('Dev ports > should throw, naming the build step, for a dev port nobody resolved', async () => {
    const { call } = await clientPage({ config: { ...PAGE_CONFIG, environment: 'development', dev: { ports: { website: 4001 } } } });
    const port = (name) => call(({ omega }, asked) => omega._devPort(asked), name);

    // Only this server's own port resolved. A number nobody resolved is a guess
    // about somebody else's stack, never a classic with a warning beside it: the
    // read fails at the call that needed it and names where the map comes from.
    for (const name of ['auth', 'firestore', 'functions', 'hosting']) {
      await assert.rejects(port(name), (error) => {
        assert.match(error.message, new RegExp(`dev port for \`${name}\``), 'names the port it wanted');
        assert.match(error.message, /OMEGA_BUILD_JSON\.config\.dev/, 'names the channel');
        assert.match(error.message, /bundle tasks at build time/, 'names the build step that writes it');
        return true;
      }, `${name} throws rather than assuming a classic`);
    }

    // A resolved map answers every one of them, with no guess.
    const ports = { auth: 9100, firestore: 8081, functions: 5002, hosting: 5003 };
    await boot(call, { ...PAGE_CONFIG, environment: 'development', dev: { ports } });
    for (const [name, number] of Object.entries(ports)) assert.strictEqual(await port(name), number);
  });

  test('Dev ports > should answer the dev website origin from the resolved map, and throw where nothing published one', async () => {
    const { call, page } = await clientPage();
    const warnings = [];
    page.on('console', (message) => { if (message.type() === 'warn') warnings.push(message.text()); });
    const origin = () => call(({ omega }) => omega.getDevWebsiteOrigin());

    // The stack published its origin (protocol and port both), and a bumped
    // https run is exactly the case a port-only map could never express
    await boot(call, { ...PAGE_CONFIG, environment: 'development', dev: { ports: { website: 4001 }, origin: 'https://localhost:4001' } });
    assert.strictEqual(await origin(), 'https://localhost:4001');

    // Nothing published one, and no classic https://localhost:4000 is
    // assumed: a wrong dev origin fails as a silent connection refusal,
    // so the miss is loud at the read instead.
    await boot(call, { ...PAGE_CONFIG, environment: 'development' });
    await assert.rejects(origin(), (error) => {
      assert.match(error.message, /dev website origin/);
      assert.match(error.message, /OMEGA_BUILD_JSON\.config\.dev/, 'names the channel');
      assert.match(error.message, /`omega dev` \(into the page chrome, per response\)/, 'names the build step that writes it');
      return true;
    });
    assert.deepStrictEqual(warnings.filter((line) => /website origin/.test(line)), [], 'nothing is assumed, so nothing is warned about');
  });

  test('Dev ports > should prefer an https (mkcert proxy) entry over plain-http hosting', async () => {
    const { call } = await clientPage({ config: { ...PAGE_CONFIG, environment: 'development', dev: { ports: { https: 5443, hosting: 5004 } } } });
    assert.strictEqual(await apiUrl(call), 'https://localhost:5443');
  });

  // Same-origin is the whole point of the proxy: the OAuth handler's sessionStorage
  // and the SDK's helper iframe land in the page's own storage partition
  test('Dev ports > should point the auth emulator at the SITE origin when the dev server proxies it, else at its own port', async () => {
    const { call } = await clientPage({ url });
    const emulator = async (dev) => {
      await boot(call, { ...PAGE_CONFIG, environment: 'development', dev });
      return call(({ omega }) => omega._authEmulatorUrl());
    };
    assert.strictEqual(await emulator({ ports: { auth: 9099 }, authEmulatorProxy: true }), 'http://localhost:3000');
    assert.strictEqual(await emulator({ ports: { auth: 9199 } }), 'http://127.0.0.1:9199');
  });

  test('Dev ports > should throw, naming the build step, when no dev map was baked at all', async () => {
    const { call } = await clientPage({ config: { ...PAGE_CONFIG, environment: 'development', cloud: MY_PROJECT } });

    // The two URL getters throw too, never answering with a classic number.
    await assert.rejects(apiUrl(call), { message: /dev port for `hosting`/ });
    await assert.rejects(apiUrl(call), { message: /OMEGA_BUILD_JSON\.config\.dev/ });
    await assert.rejects(functionsUrl(call), { message: /dev port for `functions`/ });

    // Production is untouched: it has no local stack to resolve and never did.
    assert.match(await apiUrl(call, 'production'), /^https:\/\/api\./);
  });

  test('Dev ports > with no port for the auth emulator the boot fails, and Firebase was never started', async () => {
    const { call } = await clientPage({ url });
    const cloud = { config: { ...MY_PROJECT.config, apiKey: 'made-up' } };

    await assert.rejects(boot(call, { ...PAGE_CONFIG, environment: 'development', cloud, dev: { ports: { hosting: 5004 } } }), { message: /dev port for `auth`/ });
    assert.strictEqual(await call(({ omega }) => Boolean(omega.firebaseApp || omega.firebaseAuth)), false, 'so no saved session is restored against the live project');
  });
});
