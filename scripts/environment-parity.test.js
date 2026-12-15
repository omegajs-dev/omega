/**
 * environment-parity: one capability, one call form on every framework, and ONE
 * module behind all of them (`@omega.js/config/environment`). Web and the
 * backend reach it directly; desktop and extension re-export it from their
 * mode-helpers module, so each is pinned to the identical function objects
 * rather than to a lookalike copy. It reads every framework's source, so it
 * runs in the monorepo only.
 *
 * Run: npm test -- scripts/environment-parity.test.js
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const PACKAGES_DIR = path.join(__dirname, '..', 'packages');
const CALLS = ['getEnvironment', 'isDevelopment', 'isProduction', 'isTesting'];

describe('environment-parity', () => {
  test('parity: all four frameworks answer with the ONE environment module', () => {
    const shared = require('@omega.js/config/environment');
    const web = require(path.join(PACKAGES_DIR, 'web', 'src', 'index.js'));

    for (const [framework, file] of Object.entries({
      desktop: path.join(PACKAGES_DIR, 'desktop', 'src', 'utils', 'mode-helpers.js'),
      extension: path.join(PACKAGES_DIR, 'extension', 'src', 'utils', 'mode-helpers.js'),
    })) {
      const exported = require(file);
      for (const name of CALLS) {
        assert.strictEqual(exported[name], shared[name], `@omega.js/${framework} re-exports the shared ${name}(), not a copy`);
      }
    }

    for (const name of CALLS) {
      assert.strictEqual(web[name], shared[name], `@omega.js/web re-exports the shared ${name}()`);
    }

    // The backend's Omega class forwards each to the shared module, on the env its
    // instance was booted with; it cannot be instantiated without firebase-admin and
    // a resolved project, so that surface is pinned at its definition site.
    const backend = fs.readFileSync(path.join(PACKAGES_DIR, 'backend', 'src', 'omega', 'index.js'), 'utf8');
    for (const name of CALLS) {
      assert.match(backend, new RegExp(`\\n  ${name}\\(\\) \\{\\n    return environment\\.${name}\\(\\{ env: instanceEnv\\(this\\) \\}\\);`), `@omega.js/backend's Omega forwards ${name}() to the shared module`);
    }
  });
});
