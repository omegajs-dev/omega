// Verifies the early-init customizations applied in main.js#initialize:
//   - userData path gets an environment suffix: " (Testing)" under the test
//     harness, " (Development)" in dev, untouched in production; a test run's
//     is in the project it runs in
//   - app.userAgentFallback is set to a branded template via node-powertools.template
//
// These are observable side-effects of `omega.initialize()` so we just inspect
// the live electron `app` after the harness boot.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('startup paths + global user agent', () => {
  inApp('main', ({ test, steps, omega }) => {
    const step = steps();

    test('userData path includes "(Testing)" suffix under the test harness', step(() => {
      const { app } = require('electron');
      const userData = app.getPath('userData');
      // OMEGA_ENVIRONMENT=testing → isTesting() → dedicated " (Testing)" dir, wiped at
      // boot, so test runs never read or pollute dev ("(Development)") or
      // production data on the same machine.
      return { type: typeof userData, userData };
    }), ({ type, userData }) => {
      assert.strictEqual(type, 'string');
      assert.strictEqual(userData.endsWith(' (Testing)'), true);
    });

    // The launch runs in the project, so its cwd is where the folder has to be.
    test('a test run keeps its userData in its own project', step(() => {
      const fs = require('fs');
      const path = require('path');
      const { app } = require('electron');
      return { folder: fs.realpathSync(path.dirname(app.getPath('userData'))), own: fs.realpathSync(path.join(process.cwd(), '.omega')) };
    }), ({ folder, own }) => assert.strictEqual(folder, own));

    test('testing userData dir is freshly created (wiped at boot)', step(() => {
      const fs = require('fs');
      const path = require('path');
      const { app } = require('electron');
      const userData = app.getPath('userData');
      // The wipe ran before storage.initialize(); only files written by THIS
      // boot may exist. A marker from a previous run must never survive.
      const marker = path.join(userData, '__omega-wipe-marker');
      const survived = fs.existsSync(marker);
      // Leave a marker so the NEXT run proves the wipe (self-perpetuating check).
      fs.mkdirSync(userData, { recursive: true });
      fs.writeFileSync(marker, String(Date.now()));
      return survived;
    }), (survived) => assert.strictEqual(survived, false));

    test('app.userAgentFallback is a non-empty string', step(() => {
      const { app } = require('electron');
      return { type: typeof app.userAgentFallback, userAgent: app.userAgentFallback };
    }), ({ type, userAgent }) => {
      assert.strictEqual(type, 'string');
      assert.strictEqual(userAgent.length > 0, true);
    });

    test('userAgentFallback merge tags resolved (no leftover {placeholders})', step(() => {
      const { app } = require('electron');
      return app.userAgentFallback;
    }), (userAgent) => {
      // If node-powertools.template skipped a key, the literal `{...}` would remain.
      assert.doesNotMatch(userAgent, /\{brand\.name\}/);
      assert.doesNotMatch(userAgent, /\{app\.version\}/);
      assert.doesNotMatch(userAgent, /\{chrome\}/);
    });

    test('userAgentFallback contains the brand name from config', step(() => {
      const { app } = require('electron');
      const brand = omega.config?.brand?.name
        || omega.config?.app?.productName
        || 'App';
      return { userAgent: app.userAgentFallback, brand };
    }), ({ userAgent, brand }) => assert.ok(userAgent.includes(brand), `expected ${JSON.stringify(userAgent)} to include ${JSON.stringify(brand)}`));

    test('userAgentFallback contains the chromium version from process.versions.chrome', step(() => {
      const { app } = require('electron');
      return { userAgent: app.userAgentFallback, chrome: process.versions.chrome };
    }), ({ userAgent, chrome }) => assert.ok(userAgent.includes(chrome), `expected ${JSON.stringify(userAgent)} to include ${JSON.stringify(chrome)}`));

    test('userAgentFallback shape matches the platform', step(() => {
      const { app } = require('electron');
      const expectedFragment = process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X'
        : process.platform === 'win32'  ? 'Windows NT 10.0; Win64; x64'
        : 'X11; Linux x86_64';
      return { userAgent: app.userAgentFallback, expectedFragment };
    }), ({ userAgent, expectedFragment }) => assert.ok(userAgent.includes(expectedFragment), `expected ${JSON.stringify(userAgent)} to include ${JSON.stringify(expectedFragment)}`));

    test('userAgentFallback contains AppleWebKit + Chrome + Safari segments', step(() => {
      const { app } = require('electron');
      return app.userAgentFallback;
    }), (userAgent) => {
      assert.ok(userAgent.includes('AppleWebKit/537.36'), `expected ${JSON.stringify(userAgent)} to include ${JSON.stringify('AppleWebKit/537.36')}`);
      assert.ok(userAgent.includes('Chrome/'), `expected ${JSON.stringify(userAgent)} to include ${JSON.stringify('Chrome/')}`);
      assert.ok(userAgent.includes('Safari/537.36'), `expected ${JSON.stringify(userAgent)} to include ${JSON.stringify('Safari/537.36')}`);
    });
  });
});
