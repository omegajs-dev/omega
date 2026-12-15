// Tests for src/utils/url-helpers.js on the real main-process instance the harness
// booted, plus the getEnvironment() resolution the helpers route through. Every LOCAL
// answer resolves its port from the OMEGA_*_PORT env, then the `dev.ports` map the
// bundle baked (a packaged main process has no parent env), then throws.
// getWebsiteUrl answers a whole ORIGIN: the baked `dev.origin`, else a port over https.

const fs = require('fs');
const assert = require('node:assert/strict');
const { describe, test, inApp } = require('@omega.js/desktop/test');
const { CLASSIC_PORTS } = require('../../../dist/vendor/config/ports.js');
const { ownEnv, applyEnv, changedEnvNames } = require('../../../dist/vendor/devkit/test/with-env.js');
const helpers = require('../../../dist/utils/url-helpers.js');

const ENVIRONMENTS = ['development', 'testing', 'production'];
const LOCAL = ['development', 'testing'];
// The two variables that publish the API's local port, named to remove each from a case's env.
const API_PORTS = ['OMEGA_HTTPS_PORT', 'OMEGA_HOSTING_PORT'];
// Every variable of the port channel: cleared, it is the state a packaged main process is in.
const NO_PORTS = [...API_PORTS, 'OMEGA_FUNCTIONS_PORT', 'OMEGA_WEBSITE_PORT', 'OMEGA_AUTH_PORT'];

const BRAND = { id: 'demo', url: 'https://playground.omegajs.dev' };
const CLOUD = { config: { projectId: 'demo-app' } };

// An env of the case's own that publishes `ports` and no other.
const published = (ports = {}) => ({ ...ownEnv(NO_PORTS), ...ports });

// Run `fn` with `sections` as the instance's config sections (undefined removes one),
// and put the instance's own back.
function withConfig(omega, sections, fn) {
  const own = { ...omega.config };
  Object.assign(omega.config, sections);
  try { return fn(); } finally {
    for (const name of Object.keys(sections)) {
      if (name in own) omega.config[name] = own[name]; else delete omega.config[name];
    }
  }
}

// Every case that pins a CLASSIC local answer states the baked `dev` block a
// real dev artifact carries: the bundle task bakes the classic map as the FLOOR
// of the resolved one, so the classics reach these helpers the way they reach a
// shipped dev build, from @omega.js/config.
const withClassicBakedPorts = (omega, fn) => withConfig(omega, { dev: { ports: { ...CLASSIC_PORTS } } }, fn);

describe('url-helpers (cross-context)', () => {
  inApp('main', ({ test, steps, thrownBy, omega }) => {
    const step = steps();

    // The environment reads ONE input: the `OMEGA_ENVIRONMENT` variable the lane
    // set, and the baked `config.environment` when the process has none (a packaged
    // app, which has no parent lane to inherit from).
    test('getEnvironment: the process input, then the baked config.environment', step(() => {
      const origConfigEnv = omega.config.environment;
      try {
        // The lane's variable is the answer wherever it exists.
        omega.config.environment = 'production';
        const fromVariable = ENVIRONMENTS.map((name) => omega.getEnvironment({ env: ownEnv({ OMEGA_ENVIRONMENT: name }) }));

        // With no variable, the artifact's own baked word answers.
        const env = ownEnv(['OMEGA_ENVIRONMENT']);
        const fromConfig = ENVIRONMENTS.map((name) => {
          omega.config.environment = name;
          return omega.getEnvironment({ env });
        });

        // Neither is a loud error, never a default.
        delete omega.config.environment;
        const message = thrownBy(() => omega.getEnvironment({ env }));
        return { fromVariable, fromConfig, threw: message !== null, message };
      } finally {
        if (origConfigEnv !== undefined) omega.config.environment = origConfigEnv; else delete omega.config.environment;
      }
    }), ({ fromVariable, fromConfig, threw, message }) => {
      ENVIRONMENTS.forEach((name, index) => assert.strictEqual(fromVariable[index], name));
      ENVIRONMENTS.forEach((name, index) => assert.strictEqual(fromConfig[index], name));
      assert.strictEqual(threw, true);
      assert.match(message, /OMEGA_ENVIRONMENT/);
    });

    // The three checks DERIVE from getEnvironment(), on the REAL main-process
    // omega instance, so they can never disagree with it.
    test('the three is*() checks derive from it, and exactly one is true', step(() => {
      return ENVIRONMENTS.map((name) => {
        const env = ownEnv({ OMEGA_ENVIRONMENT: name });
        return {
          name,
          development: omega.isDevelopment({ env }),
          testing: omega.isTesting({ env }),
          production: omega.isProduction({ env }),
        };
      });
    }), (value) => {
      for (const { name, development, testing, production } of value) {
        assert.strictEqual(development, name === 'development');
        assert.strictEqual(testing, name === 'testing');
        assert.strictEqual(production, name === 'production');
        assert.strictEqual([development, testing, production].filter(Boolean).length, 1);
      }
    });

    test('getFunctionsUrl: dev returns localhost:5001/<projectId>/us-central1', step(() => {
      omega.config.cloud = omega.config.cloud || {};
      omega.config.cloud.config = omega.config.cloud.config || {};
      const orig = omega.config.cloud.config.projectId;
      omega.config.cloud.config.projectId = 'demo-app';
      try {
        return withClassicBakedPorts(omega, () => omega.getFunctionsUrl('development'));
      } finally { omega.config.cloud.config.projectId = orig; }
    }), (value) => assert.strictEqual(value, 'http://127.0.0.1:5001/demo-app/us-central1'));

    test('getFunctionsUrl: prod returns us-central1-<projectId>.cloudfunctions.net', step(() => {
      omega.config.cloud = omega.config.cloud || {};
      omega.config.cloud.config = omega.config.cloud.config || {};
      const orig = omega.config.cloud.config.projectId;
      omega.config.cloud.config.projectId = 'demo-app';
      try {
        return omega.getFunctionsUrl('production');
      } finally { omega.config.cloud.config.projectId = orig; }
    }), (value) => assert.strictEqual(value, 'https://us-central1-demo-app.cloudfunctions.net'));

    test('getFunctionsUrl: throws when projectId missing', step(() => {
      const orig = omega.config.cloud?.config?.projectId;
      if (omega.config.cloud?.config) delete omega.config.cloud.config.projectId;
      try {
        const message = thrownBy(() => omega.getFunctionsUrl('production'));
        return { threw: message !== null, message };
      } finally {
        if (orig !== undefined) omega.config.cloud.config.projectId = orig;
      }
    }), ({ threw, message }) => {
      assert.strictEqual(threw, true);
      assert.match(message, /cloud\.config\.projectId/);
    });

    test('getApiUrl: dev returns http://127.0.0.1:5002 from the baked classic map', step(() => {
      const env = ownEnv(API_PORTS);
      return withClassicBakedPorts(omega, () => omega.getApiUrl('development', { env }));
    }), (value) => assert.strictEqual(value, 'http://127.0.0.1:5002'));

    test('getApiUrl: testing also returns http://127.0.0.1:5002 (local, not prod)', step(() => {
      // Testing resolves to the local URL just like development: tests must hit the
      // local emulator, never the production API.
      const env = ownEnv(API_PORTS);
      return withClassicBakedPorts(omega, () => omega.getApiUrl('testing', { env }));
    }), (value) => assert.strictEqual(value, 'http://127.0.0.1:5002'));

    // The env channel mirrors @omega.js/backend's getApiUrl: a published
    // OMEGA_HTTPS_PORT (mgr serve's mkcert proxy) wins with https; else a
    // published OMEGA_HOSTING_PORT is plain http to the hosting emulator.
    test('getApiUrl: dev follows OMEGA_HTTPS_PORT (https) then OMEGA_HOSTING_PORT (http)', step(() => ({
      hosting: omega.getApiUrl('development', { env: ownEnv({ OMEGA_HOSTING_PORT: '5099', OMEGA_HTTPS_PORT: undefined }) }),
      https: omega.getApiUrl('development', { env: ownEnv({ OMEGA_HOSTING_PORT: '5099', OMEGA_HTTPS_PORT: '5443' }) }),
    })), ({ hosting, https }) => {
      assert.strictEqual(hosting, 'http://127.0.0.1:5099');
      assert.strictEqual(https, 'https://localhost:5443');
    });

    // The baked `dev.ports` map (written by the bundle task from the sibling
    // backend's ports file) is the second channel, behind the env and ahead of
    // the classics, on the REAL main-process omega shape.
    test('getApiUrl: dev follows the baked dev.ports map when no env is published', step(() => {
      const origDev = omega.config.dev;
      try {
        const env = ownEnv(API_PORTS);
        omega.config.dev = { ports: { hosting: 5012 } };
        const hosting = omega.getApiUrl('development', { env });
        omega.config.dev = { ports: { hosting: 5012, https: 5003 } };
        const https = omega.getApiUrl('development', { env });
        delete omega.config.dev.ports.https;
        const envWins = omega.getApiUrl('development', { env: { ...env, OMEGA_HOSTING_PORT: '5099' } });
        return { hosting, https, envWins };
      } finally {
        if (origDev !== undefined) omega.config.dev = origDev; else delete omega.config.dev;
      }
    }), ({ hosting, https, envWins }) => {
      assert.strictEqual(hosting, 'http://127.0.0.1:5012');
      assert.strictEqual(https, 'https://localhost:5003');
      assert.strictEqual(envWins, 'http://127.0.0.1:5099');
    });

    // authDomain is an auth-only concern: the API base must come from brand.url,
    // never authDomain.
    test('getApiUrl: prod returns api.<brand.url host>, never api.<authDomain>', step(() => {
      omega.config.brand = omega.config.brand || {};
      const origUrl = omega.config.brand.url;
      omega.config.brand.url = 'https://demo-app.example.com';
      omega.config.cloud = omega.config.cloud || {};
      omega.config.cloud.config = omega.config.cloud.config || {};
      const origAuth = omega.config.cloud.config.authDomain;
      omega.config.cloud.config.authDomain = 'demo-app.firebaseapp.com';
      try {
        return omega.getApiUrl('production');
      } finally {
        omega.config.brand.url = origUrl;
        omega.config.cloud.config.authDomain = origAuth;
      }
    }), (value) => assert.strictEqual(value, 'https://api.demo-app.example.com'));

    test('getApiUrl: throws when brand.url missing in prod', step(() => {
      omega.config.brand = omega.config.brand || {};
      const orig = omega.config.brand.url;
      delete omega.config.brand.url;
      try {
        const message = thrownBy(() => omega.getApiUrl('production'));
        return { threw: message !== null, message };
      } finally {
        if (orig !== undefined) omega.config.brand.url = orig;
      }
    }), ({ threw, message }) => {
      assert.strictEqual(threw, true);
      assert.match(message, /brand\.url/);
    });

    test('getWebsiteUrl: dev returns https://localhost:4000 from the baked classic map', step(() => {
      const env = ownEnv(['OMEGA_WEBSITE_PORT']);
      return withClassicBakedPorts(omega, () => omega.getWebsiteUrl('development', { env }));
    }), (value) => assert.strictEqual(value, 'https://localhost:4000'));

    test('getWebsiteUrl: dev follows the OMEGA_WEBSITE_PORT env variable', step(() => {
      return omega.getWebsiteUrl('development', { env: ownEnv({ OMEGA_WEBSITE_PORT: '4001' }) });
    }), (value) => assert.strictEqual(value, 'https://localhost:4001'));

    // The baked `dev.origin` (the live website's published origin, scheme
    // included) is the complete fact and outranks the env port, on the REAL
    // main-process omega shape; getAuthUrl rides it by construction.
    test('getWebsiteUrl: dev follows the baked dev.origin over OMEGA_WEBSITE_PORT', step(() => {
      const origDev = omega.config.dev;
      try {
        const env = ownEnv({ OMEGA_WEBSITE_PORT: '4001' });
        omega.config.dev = { origin: 'https://localhost:4123' };
        return {
          website: omega.getWebsiteUrl('development', { env }),
          authOrigin: new URL(omega.getAuthUrl('development', undefined, { env })).origin,
        };
      } finally {
        if (origDev !== undefined) omega.config.dev = origDev; else delete omega.config.dev;
      }
    }), ({ website, authOrigin }) => {
      assert.strictEqual(website, 'https://localhost:4123');
      assert.strictEqual(authOrigin, 'https://localhost:4123');
    });

    test('getWebsiteUrl: prod returns config.brand.url', step(() => {
      omega.config.brand = omega.config.brand || {};
      const orig = omega.config.brand.url;
      omega.config.brand.url = 'https://example.com';
      try {
        return omega.getWebsiteUrl('production');
      } finally { omega.config.brand.url = orig; }
    }), (value) => assert.strictEqual(value, 'https://example.com'));

    test('getWebsiteUrl: throws in prod when brand.url is missing', step(() => {
      const orig = omega.config.brand?.url;
      if (omega.config.brand) delete omega.config.brand.url;
      try {
        const message = thrownBy(() => omega.getWebsiteUrl('production'));
        return { threw: message !== null, message };
      } finally {
        if (orig !== undefined) omega.config.brand.url = orig;
      }
    }), ({ threw, message }) => {
      assert.strictEqual(threw, true);
      assert.match(message, /brand\.url/);
    });

    // Assert by DECOMPOSING the URL with the same parsing the website performs
    // (searchParams round-trip), not by string-matching encodings.
    test('getAuthUrl: chains /signin → /token → <brand.id>://auth/token (dev)', step(() => {
      omega.config.brand = omega.config.brand || {};
      const origId = omega.config.brand.id;
      omega.config.brand.id = 'demo';
      try {
        return withClassicBakedPorts(omega, () => {
          const url = new URL(omega.getAuthUrl('development'));
          const tokenUrl = new URL(url.searchParams.get('returnUrl'));
          return {
            origin: url.origin,
            pathname: url.pathname,
            tokenOrigin: tokenUrl.origin,
            tokenPathname: tokenUrl.pathname,
            returnUrl: tokenUrl.searchParams.get('returnUrl'),
          };
        });
      } finally {
        if (origId !== undefined) omega.config.brand.id = origId; else delete omega.config.brand.id;
      }
    }), ({ origin, pathname, tokenOrigin, tokenPathname, returnUrl }) => {
      assert.strictEqual(origin, 'https://localhost:4000');
      assert.strictEqual(pathname, '/signin');
      assert.strictEqual(tokenOrigin, 'https://localhost:4000');
      assert.strictEqual(tokenPathname, '/token');
      assert.strictEqual(returnUrl, 'demo://auth/token');
    });

    test('getAuthUrl: prod rides brand.url', step(() => {
      omega.config.brand = omega.config.brand || {};
      const origId = omega.config.brand.id;
      const origUrl = omega.config.brand.url;
      omega.config.brand.id = 'demo';
      omega.config.brand.url = 'https://example.com';
      try {
        const url = new URL(omega.getAuthUrl('production'));
        const tokenUrl = new URL(url.searchParams.get('returnUrl'));
        return {
          origin: url.origin,
          pathname: url.pathname,
          tokenOrigin: tokenUrl.origin,
          returnUrl: tokenUrl.searchParams.get('returnUrl'),
        };
      } finally {
        if (origId !== undefined) omega.config.brand.id = origId; else delete omega.config.brand.id;
        if (origUrl !== undefined) omega.config.brand.url = origUrl; else delete omega.config.brand.url;
      }
    }), ({ origin, pathname, tokenOrigin, returnUrl }) => {
      assert.strictEqual(origin, 'https://example.com');
      assert.strictEqual(pathname, '/signin');
      assert.strictEqual(tokenOrigin, 'https://example.com');
      assert.strictEqual(returnUrl, 'demo://auth/token');
    });

    // The dev loopback return channel (lib/auth-flow.js) swaps the final hop.
    test('getAuthUrl: optional returnUrl overrides the final hop', step(() => {
      omega.config.brand = omega.config.brand || {};
      const origId = omega.config.brand.id;
      omega.config.brand.id = 'demo';
      try {
        const loopback = 'http://127.0.0.1:49152/auth/token?state=abc';
        return withClassicBakedPorts(omega, () => {
          const url = new URL(omega.getAuthUrl('development', loopback));
          const tokenUrl = new URL(url.searchParams.get('returnUrl'));
          return { loopback, tokenPathname: tokenUrl.pathname, returnUrl: tokenUrl.searchParams.get('returnUrl') };
        });
      } finally {
        if (origId !== undefined) omega.config.brand.id = origId; else delete omega.config.brand.id;
      }
    }), ({ loopback, tokenPathname, returnUrl }) => {
      assert.strictEqual(tokenPathname, '/token');
      assert.strictEqual(returnUrl, loopback);
    });

    test('getAuthUrl: throws when brand.id missing', step(() => {
      const orig = omega.config.brand?.id;
      if (omega.config.brand) delete omega.config.brand.id;
      try {
        return withClassicBakedPorts(omega, () => {
          const message = thrownBy(() => omega.getAuthUrl('development'));
          return { threw: message !== null, message };
        });
      } finally {
        if (orig !== undefined) omega.config.brand.id = orig;
      }
    }), ({ threw, message }) => {
      assert.strictEqual(threw, true);
      assert.match(message, /brand\.id/);
    });

    // With no argument, the getters take the CURRENT environment, which is
    // the one input: whatever the lane named for this process.
    test('getWebsiteUrl: respects the current environment when no arg passed', step(() => {
      omega.config.brand = omega.config.brand || {};
      const origUrl = omega.config.brand.url;
      omega.config.brand.url = 'https://example.com';
      try {
        return {
          development: withClassicBakedPorts(omega, () => omega.getWebsiteUrl(undefined, { env: ownEnv({ OMEGA_ENVIRONMENT: 'development', OMEGA_WEBSITE_PORT: undefined }) })),
          production: omega.getWebsiteUrl(undefined, { env: ownEnv({ OMEGA_ENVIRONMENT: 'production' }) }),
        };
      } finally {
        omega.config.brand.url = origUrl;
      }
    }), ({ development, production }) => {
      assert.strictEqual(development, 'https://localhost:4000');
      assert.strictEqual(production, 'https://example.com');
    });

    test('an env handed in is read, and process.env is left as it was', step(() => {
      const before = { ...process.env };
      return withConfig(omega, { dev: { ports: { hosting: 5012 } } }, () => ({
        url: omega.getApiUrl('testing', { env: published({ OMEGA_HOSTING_PORT: '5022' }) }),
        changed: changedEnvNames(before),
      }));
    }), ({ url, changed }) => {
      assert.strictEqual(url, 'http://127.0.0.1:5022');
      assert.deepStrictEqual(changed, []);
    });

    test('localPort and requiredPort answer from the env they are given, then the baked map', step(() => {
      const env = published({ OMEGA_HOSTING_PORT: '5022' });
      return withConfig(omega, { dev: { ports: { hosting: 5012 } } }, () => [helpers.localPort, helpers.requiredPort].map((read) => [
        read(omega, 'hosting', { env }),
        read(omega, 'hosting', { env: published() }),
      ]));
    }), (value) => assert.deepStrictEqual(value, [[5022, 5012], [5022, 5012]]));

    // No classic port answers here: a dev build always bakes the resolved map,
    // so neither channel answering means the artifact is broken, and a wrong
    // base is a silent connection refusal or a hit on a neighbouring project's stack.
    test('neither channel → a throw naming the port and the bundle task, for each local URL', step(() => {
      const env = published();
      return withConfig(omega, { dev: undefined, brand: BRAND, cloud: CLOUD }, () => LOCAL.map((environment) => ({
        hosting: thrownBy(() => omega.getApiUrl(environment, { env })),
        functions: thrownBy(() => omega.getFunctionsUrl(environment, { env })),
        website: thrownBy(() => omega.getWebsiteUrl(environment, { env })),
        auth: thrownBy(() => helpers.getAuthEmulatorUrl(omega, { env })),
      })));
    }), (value) => {
      assert.strictEqual(value.length, LOCAL.length);
      for (const thrown of value) {
        for (const [port, message] of Object.entries(thrown)) {
          assert.ok(message?.includes(`dev port for \`${port}\``), `${port}: ${message}`);
          assert.match(message, /bundle task/);
        }
      }
    });

    test('getFunctionsUrl and getWebsiteUrl: a BUMPED baked port answers, and the env port wins over it', step(() => {
      const env = published({ OMEGA_FUNCTIONS_PORT: '5021', OMEGA_WEBSITE_PORT: '4002' });
      return withConfig(omega, { dev: { ports: { functions: 5011, website: 4001 } }, cloud: CLOUD }, () => [published(), env].map((each) => [
        omega.getFunctionsUrl('development', { env: each }),
        omega.getWebsiteUrl('development', { env: each }),
      ]));
    }), ([baked, fromEnv]) => {
      assert.deepStrictEqual(baked, ['http://127.0.0.1:5011/demo-app/us-central1', 'https://localhost:4001']);
      assert.deepStrictEqual(fromEnv, ['http://127.0.0.1:5021/demo-app/us-central1', 'https://localhost:4002']);
    });

    // lib/auth.js connects a TESTING run's auth to this URL, on 127.0.0.1 like
    // every plain-http emulator.
    test('getAuthEmulatorUrl: the auth emulator rides the same chain (lib/auth.js)', step(() => {
      return withConfig(omega, { dev: { ports: { auth: 9109 } } }, () => [
        helpers.getAuthEmulatorUrl(omega, { env: published() }),
        helpers.getAuthEmulatorUrl(omega, { env: published({ OMEGA_AUTH_PORT: '9119' }) }),
      ]);
    }), (value) => assert.deepStrictEqual(value, ['http://127.0.0.1:9109', 'http://127.0.0.1:9119']));

    test('production ignores every local channel', step(() => {
      const env = published({ OMEGA_HOSTING_PORT: '5022', OMEGA_FUNCTIONS_PORT: '5021', OMEGA_WEBSITE_PORT: '4002' });
      const dev = { ports: { hosting: 5012, functions: 5011, website: 4001 }, origin: 'https://localhost:4123' };
      return withConfig(omega, { dev, brand: BRAND, cloud: CLOUD }, () => [
        omega.getApiUrl('production', { env }),
        omega.getFunctionsUrl('production', { env }),
        omega.getWebsiteUrl('production', { env }),
      ]);
    }), (value) => assert.deepStrictEqual(value, [
      'https://api.playground.omegajs.dev',
      'https://us-central1-demo-app.cloudfunctions.net',
      'https://playground.omegajs.dev',
    ]));

    test('production on a default Pages host gives the project\'s omega_api Cloud Functions address, and throws without a project id', step(() => {
      const brand = { ...BRAND, url: 'https://ian.github.io/site' };
      return {
        address: withConfig(omega, { brand, cloud: CLOUD }, () => omega.getApiUrl('production')),
        message: withConfig(omega, { brand, cloud: undefined }, () => thrownBy(() => omega.getApiUrl('production'))),
      };
    }), ({ address, message }) => {
      assert.strictEqual(address, 'https://us-central1-demo-app.cloudfunctions.net/omega_api');
      assert.match(message, /cloud\.config\.projectId/);
    });
  });

  // An app of its own: the process names a port for good, which only a call handed no env reads.
  inApp('main', ({ test, omega }) => {
    test('with no env handed in, the port of process.env wins over the baked value', () => {
      applyEnv({ OMEGA_HTTPS_PORT: undefined, OMEGA_HOSTING_PORT: '5031' });
      return withConfig(omega, { dev: { ports: { hosting: 5012 } } }, () => omega.getApiUrl('testing'));
    }, (value) => assert.strictEqual(value, 'http://127.0.0.1:5031'));
  });

  // Plain functions the `Omega` classes call with themselves as `context`:
  // no mixin onto a constructor
  test('exports { getApiUrl, localPort, requiredPort } and no attachTo', () => {
    assert.strictEqual(helpers.attachTo, undefined);
    assert.strictEqual(typeof helpers.getApiUrl, 'function');
    assert.strictEqual(typeof helpers.localPort, 'function');
    assert.strictEqual(typeof helpers.requiredPort, 'function');
  });

  // The classic numbers live ONLY in @omega.js/config: the bundle task bakes
  // them into the artifact as the floor of the resolved map, and this module
  // reads that map. A copy here would be a second home that drifts.
  test('no classic constants live in this module', () => {
    assert.strictEqual(helpers.CLASSIC_DEV_ORIGIN, undefined);
    const source = fs.readFileSync(require.resolve('../../../dist/utils/url-helpers.js'), 'utf8');
    const code = source.split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');
    for (const classic of ['4000', '5001', '5002', '9099']) {
      assert.ok(!code.includes(classic), `expected ${JSON.stringify(code)} not to include ${JSON.stringify(classic)}`);
    }
  });
});
