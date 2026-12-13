// The boot fixture's manifest is a CONTRACT with ensure-target: every gulp verb runs
// ensureTarget first and the boot runner builds the fixture with gulp, so the fixture
// must declare the framework and satisfy its peers, like a real consumer. This is the
// fast-lane pin: a peer added to the framework fails here, not as a network install.

const path = require('path');

const build = require('../../../dist/build.js');

const package = build.getPackage('main');
const fixture = require(path.join(__dirname, '..', '..', '..', 'dist', 'test', 'fixtures', 'consumer-app', 'package.json'));
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/desktop/test');

describe('boot fixture manifest: a converged consumer, so the boot layer runs offline', () => {
  const step = steps();

  test('the fixture declares the framework: ensureTarget\'s locality check refuses without it', step(() => {
    assert.strictEqual(Boolean(fixture.devDependencies[package.name] || (fixture.dependencies || {})[package.name]), true);
  }));

  test('the fixture declares every peer the framework requires: nothing installs on a boot run', step(() => {
    const declared = { ...(fixture.dependencies || {}), ...fixture.devDependencies };

    for (const [peer, range] of Object.entries(package.peerDependencies || {})) {
      // The RANGE the framework asks for, verbatim: the peer check compares
      // the declared spec against it, so anything else re-opens the install.
      assert.strictEqual(declared[peer], range);
    }
  }));
});
