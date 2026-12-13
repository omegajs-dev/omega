// Tests for src/utils/url-helpers.js (getFunctionsUrl / getApiUrl / getWebsiteUrl)
// plus the getEnvironment() resolution they depend on (getEnvironment itself is the
// SSOT defined in src/utils/mode-helpers.js; these tests exercise it through the
// omega instance because the URL helpers route through `this.config` and `this.getEnvironment()`).
// The instance (already bootstrapped by the test harness) is the natural object under test.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');
const { CLASSIC_PORTS } = require('../../../dist/vendor/config/ports.js');
const { withEnv } = require('../../../dist/vendor/devkit/test/with-env.js');

const ENVIRONMENTS = ['development', 'testing', 'production'];

// Every case that pins a CLASSIC local answer states the baked `dev` block a
// real dev artifact carries: the bundle task bakes the classic map as the FLOOR
// of the resolved one, so the classics reach these helpers the way they reach a
// shipped dev build, from @omega.js/config.
function withClassicBakedPorts(omega, fn) {
  const original = omega.config.dev;
  omega.config.dev = { ports: { ...CLASSIC_PORTS } };
  try { return fn(); } finally {
    if (original !== undefined) omega.config.dev = original; else delete omega.config.dev;
  }
}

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
        const fromVariable = ENVIRONMENTS.map((name) => withEnv({ OMEGA_ENVIRONMENT: name }, () => omega.getEnvironment()));

        return withEnv({ OMEGA_ENVIRONMENT: undefined }, () => {
          // With no variable, the artifact's own baked word answers.
          const fromConfig = ENVIRONMENTS.map((name) => {
            omega.config.environment = name;
            return omega.getEnvironment();
          });

          // Neither is a loud error, never a default.
          delete omega.config.environment;
          const message = thrownBy(() => omega.getEnvironment());
          return { fromVariable, fromConfig, threw: message !== null, message };
        });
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
      return ENVIRONMENTS.map((name) => withEnv({ OMEGA_ENVIRONMENT: name }, () => ({
        name,
        development: omega.isDevelopment(),
        testing: omega.isTesting(),
        production: omega.isProduction(),
      })));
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
      return withEnv(['OMEGA_HTTPS_PORT', 'OMEGA_HOSTING_PORT'],
        () => withClassicBakedPorts(omega, () => omega.getApiUrl('development')));
    }), (value) => assert.strictEqual(value, 'http://127.0.0.1:5002'));

    test('getApiUrl: testing also returns http://127.0.0.1:5002 (local, not prod)', step(() => {
      // Testing resolves to the local URL just like development: tests must hit the
      // local emulator, never the production API.
      return withEnv(['OMEGA_HTTPS_PORT', 'OMEGA_HOSTING_PORT'],
        () => withClassicBakedPorts(omega, () => omega.getApiUrl('testing')));
    }), (value) => assert.strictEqual(value, 'http://127.0.0.1:5002'));

    // The env channel mirrors @omega.js/backend's getApiUrl: a published
    // OMEGA_HTTPS_PORT (mgr serve's mkcert proxy) wins with https; else a
    // published OMEGA_HOSTING_PORT is plain http to the hosting emulator.
    test('getApiUrl: dev follows OMEGA_HTTPS_PORT (https) then OMEGA_HOSTING_PORT (http)', step(() => ({
      hosting: withEnv({ OMEGA_HOSTING_PORT: '5099', OMEGA_HTTPS_PORT: undefined }, () => omega.getApiUrl('development')),
      https: withEnv({ OMEGA_HOSTING_PORT: '5099', OMEGA_HTTPS_PORT: '5443' }, () => omega.getApiUrl('development')),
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
        return withEnv(['OMEGA_HTTPS_PORT', 'OMEGA_HOSTING_PORT'], () => {
          omega.config.dev = { ports: { hosting: 5012 } };
          const hosting = omega.getApiUrl('development');
          omega.config.dev = { ports: { hosting: 5012, https: 5003 } };
          const https = omega.getApiUrl('development');
          delete omega.config.dev.ports.https;
          const envWins = withEnv({ OMEGA_HOSTING_PORT: '5099' }, () => omega.getApiUrl('development'));
          return { hosting, https, envWins };
        });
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
      return withEnv(['OMEGA_WEBSITE_PORT'],
        () => withClassicBakedPorts(omega, () => omega.getWebsiteUrl('development')));
    }), (value) => assert.strictEqual(value, 'https://localhost:4000'));

    test('getWebsiteUrl: dev follows the OMEGA_WEBSITE_PORT env variable', step(() => {
      return withEnv({ OMEGA_WEBSITE_PORT: '4001' }, () => omega.getWebsiteUrl('development'));
    }), (value) => assert.strictEqual(value, 'https://localhost:4001'));

    // The baked `dev.origin` (the live website's published origin, scheme
    // included) is the complete fact and outranks the env port, on the REAL
    // main-process omega shape; getAuthUrl rides it by construction.
    test('getWebsiteUrl: dev follows the baked dev.origin over OMEGA_WEBSITE_PORT', step(() => {
      const origDev = omega.config.dev;
      try {
        return withEnv({ OMEGA_WEBSITE_PORT: '4001' }, () => {
          omega.config.dev = { origin: 'https://localhost:4123' };
          return {
            website: omega.getWebsiteUrl('development'),
            authOrigin: new URL(omega.getAuthUrl('development')).origin,
          };
        });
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
          development: withEnv({ OMEGA_ENVIRONMENT: 'development' },
            () => withClassicBakedPorts(omega, () => omega.getWebsiteUrl())),
          production: withEnv({ OMEGA_ENVIRONMENT: 'production' }, () => omega.getWebsiteUrl()),
        };
      } finally {
        omega.config.brand.url = origUrl;
      }
    }), ({ development, production }) => {
      assert.strictEqual(development, 'https://localhost:4000');
      assert.strictEqual(production, 'https://example.com');
    });
  });
});
