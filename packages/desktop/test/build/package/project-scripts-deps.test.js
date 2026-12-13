// Build-layer test: every npx-invoked tool in the synced projectScripts must
// be a DECLARED peer dependency, since an outside-the-monorepo consumer has no
// hoisted root to fall back on.
//
// The build-mode env flags are set in-process by the CLI verbs, so the scripts
// invoke nothing but the framework's own verbs, spelled bare (`omega build`):
// cross-env is gone from the scaffold, desktop's own deps and the peer map.

const path = require('path');
const fs = require('fs');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/desktop/test');
const { projectScripts } = require('../../../dist/vendor/devkit/verb-scripts.js');

describe('projectScripts: npx tools are declared peers', () => {
  const step = steps();

  test('every non-omega npx tool used by projectScripts is in peerDependencies', step(() => {
    const pkg = require(path.join(__dirname, '..', '..', '..', 'package.json'));
    const peers = pkg.peerDependencies || {};

    const tools = new Set();
    for (const script of Object.values(projectScripts(pkg))) {
      for (const match of String(script).matchAll(/npx\s+([a-z0-9@/_-]+)/g)) {
        const tool = match[1];
        if (tool !== 'omega' && !tool.startsWith('@omega.js/')) {
          tools.add(tool);
        }
      }
    }

    for (const tool of tools) {
      assert.strictEqual(Boolean(peers[tool]), true);
    }
  }));

  test('the build-mode env flags live in the CLI verbs, not in the scaffolded scripts', step(() => {
    const pkg = require(path.join(__dirname, '..', '..', '..', 'package.json'));
    const scripts = projectScripts(pkg);

    for (const script of Object.values(scripts)) {
      assert.ok(!String(script).includes('cross-env'), `expected ${JSON.stringify(String(script))} not to include ${JSON.stringify('cross-env')}`);
      assert.strictEqual(/OMEGA_BUILD_MODE|OMEGA_IS_PUBLISH/.test(String(script)), false);
      // Bare verbs inside a package script: the `npx` prefix is
      // for docs and the terminal, never for a script npm already puts
      // node_modules/.bin on the path for.
      assert.ok(!String(script).includes('npx omega'), `expected ${JSON.stringify(String(script))} not to include ${JSON.stringify('npx omega')}`);
    }

    assert.strictEqual(scripts.build, 'omega build');
    assert.strictEqual(scripts.package, 'omega package');
    assert.strictEqual(scripts['package:quick'], 'omega package --quick');
    // A single-target command is the CLI's, reached from the brand root, never a script
    assert.strictEqual(scripts.publish, undefined);
    assert.strictEqual(scripts.release, undefined);
    assert.strictEqual(scripts['release:local'], 'omega publish --local');
  }));

  test('cross-env is not declared anywhere in @omega.js/desktop', step(() => {
    const pkg = require(path.join(__dirname, '..', '..', '..', 'package.json'));

    assert.strictEqual(Boolean((pkg.dependencies || {})['cross-env']), false);
    assert.strictEqual(Boolean((pkg.devDependencies || {})['cross-env']), false);
    assert.strictEqual(Boolean((pkg.peerDependencies || {})['cross-env']), false);
  }));

  test('ensure-target scaffolds no cross-env into the consumer', step(() => {
    const source = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'dist', 'commands', 'lib', 'ensure-target.js'), 'utf8');
    assert.ok(!source.includes('cross-env'), `expected ${JSON.stringify(source)} not to include ${JSON.stringify('cross-env')}`);
  }));
});
