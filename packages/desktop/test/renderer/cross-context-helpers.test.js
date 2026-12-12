// Renderer-layer tests for the cross-context helpers on the renderer `omega`
// instance: `isDevelopment / isProduction / isTesting / getEnvironment` and
// `getApiUrl / getFunctionsUrl` (the @omega.js/client base class's own), plus
// desktop's `getVersion / getWebsiteUrl`, inside a real renderer process.

// The renderer-preload (harness/renderer-preload.js) builds the real renderer
// instance and exposes its helpers via contextBridge as `window.__omegaTestInstance`.
// The frame is sent into the page as text: a case reaches the handed names and `window`.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('cross-context helpers (renderer)', () => {
  inApp('renderer', ({ test, steps }) => {
    const step = steps();

    test('__omegaTestInstance is exposed by the test preload, over a built instance', step(() => {
      const instance = window.__omegaTestInstance;
      const facts = { type: typeof instance, present: Boolean(instance) };
      if (instance && !instance.built()) {
        throw new Error(`the renderer instance did not build: ${instance.error()}`);
      }
      return facts;
    }), ({ type, present }) => {
      assert.strictEqual(type, 'object');
      assert.ok(present);
    });

    test('isTesting() returns true (this lane named OMEGA_ENVIRONMENT=testing)', step(() => {
      return window.__omegaTestInstance.isTesting();
    }), (value) => assert.strictEqual(value, true));

    // Nothing here reads app.isPackaged or NODE_ENV: the preload has a process,
    // so the lane's OMEGA_ENVIRONMENT answers, and a real renderer bundle
    // answers from the baked config.environment.
    test('isDevelopment() answers the one input, with no renderer-specific sniff', step(() => {
      const v = window.__omegaTestInstance.isDevelopment();
      return { v };
    }), ({ v }) => {
      assert.strictEqual(typeof v, 'boolean');
      assert.strictEqual(v, false);
    });

    test('environments are mutually exclusive: exactly one of dev/testing/prod is true', step(() => {
      return {
        dev: window.__omegaTestInstance.isDevelopment(),
        testing: window.__omegaTestInstance.isTesting(),
        prod: window.__omegaTestInstance.isProduction(),
      };
    }), ({ dev, testing, prod }) => {
      // This lane named testing; dev and prod are both false.
      assert.strictEqual(testing, true);
      assert.strictEqual(dev, false);
      assert.strictEqual(prod, false);
      assert.strictEqual([dev, testing, prod].filter(Boolean).length, 1);
    });

    test('getVersion() returns a string or null without throwing', step(() => {
      const v = window.__omegaTestInstance.getVersion();
      // In renderer, `electron.app` is unavailable and process.cwd()/package.json
      // resolves to whatever the test harness was launched from: either a string
      // or null. Assert just the shape.
      return v === null || typeof v === 'string';
    }), (value) => assert.strictEqual(value, true));

    // The test runner names OMEGA_ENVIRONMENT=testing, and this preload has a
    // process to read it from, so it wins over whatever the artifact was baked as.
    // A real renderer bundle has no process and takes the baked word.
    test('getEnvironment(): the lane variable wins over the baked config.environment', step(() => {
      window.__omegaTestInstance.setConfig('environment', 'production');
      const overProduction = window.__omegaTestInstance.getEnvironment();
      window.__omegaTestInstance.setConfig('environment', 'development');
      const overDevelopment = window.__omegaTestInstance.getEnvironment();
      // Reset.
      window.__omegaTestInstance.setConfig('environment', 'production');
      return { overProduction, overDevelopment };
    }), ({ overProduction, overDevelopment }) => {
      assert.strictEqual(overProduction, 'testing');
      assert.strictEqual(overDevelopment, 'testing');
    });

    test('getFunctionsUrl: dev → localhost:5001/<projectId>/us-central1', step(() => {
      return window.__omegaTestInstance.getFunctionsUrl('development');
    }), (value) => assert.strictEqual(value, 'http://127.0.0.1:5001/demo-app/us-central1'));

    test('getFunctionsUrl: prod → us-central1-<projectId>.cloudfunctions.net', step(() => {
      return window.__omegaTestInstance.getFunctionsUrl('production');
    }), (value) => assert.strictEqual(value, 'https://us-central1-demo-app.cloudfunctions.net'));

    // The client's own getApiUrl, the one `omega.request()` calls: a baked
    // `hosting` port with no `https` one is the emulator on 127.0.0.1
    test('getApiUrl: dev → http://127.0.0.1:5002 (the client base class answers)', step(() => {
      return window.__omegaTestInstance.getApiUrl('development');
    }), (value) => assert.strictEqual(value, 'http://127.0.0.1:5002'));

    // The API base rides brand.url, never authDomain: that value is an auth-only concern.
    test('getApiUrl: prod → api.<brand.url host>', step(() => {
      return window.__omegaTestInstance.getApiUrl('production');
    }), (value) => assert.strictEqual(value, 'https://api.example.com'));

    test('getWebsiteUrl: dev → https://localhost:4000, from the baked classic map', step(() => {
      return window.__omegaTestInstance.getWebsiteUrl('development');
    }), (value) => assert.strictEqual(value, 'https://localhost:4000'));

    test('getWebsiteUrl: prod → config.brand.url', step(() => {
      return window.__omegaTestInstance.getWebsiteUrl('production');
    }), (value) => assert.strictEqual(value, 'https://example.com'));

    // This lane is testing, so the no-arg form resolves LOCAL regardless of what
    // the artifact was baked as: that's the safety guarantee. An explicit env arg
    // bypasses the current environment and pins the mapping.
    test('getWebsiteUrl: no-arg resolves local under testing; explicit arg overrides', step(() => {
      window.__omegaTestInstance.setConfig('environment', 'production');
      return {
        noArg: window.__omegaTestInstance.getWebsiteUrl(),
        production: window.__omegaTestInstance.getWebsiteUrl('production'),
        development: window.__omegaTestInstance.getWebsiteUrl('development'),
      };
    }), ({ noArg, production, development }) => {
      assert.strictEqual(noArg, 'https://localhost:4000');
      assert.strictEqual(production, 'https://example.com');
      assert.strictEqual(development, 'https://localhost:4000');
    });
  });
});
