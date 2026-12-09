/**
 * Test: cli/utils/ensure-target.js — the engines.node stamp
 * The engines.node stamp derives from the FRAMEWORK's pinned Cloud Functions
 * runtime (`omega.functionsRuntime` — engines.node is the dev floor `>=22.22`,
 * not a version) — never the ambient process. The scaffold must produce the
 * same app under any shell Node (cp195 journey catch: an ambient-24 run
 * stamped 24 against the v22/* .nvmrc default and `omega dev` died on the
 * omega.initialize() version mismatch).
 */
const path = require('path');
const fs = require('fs');

const { ensureTargetOffline } = require('./_ensure-target-offline.js');
const frameworkPackage = require('../../package.json');
require('../../dist/vendor/devkit/test/temp-home.js');
const assert = require('node:assert/strict');
const { describe, test, writeTree } = require('@omega.js/backend/test');

// ensureTarget() against a bare manifest in a temp dir runs the REAL stamp
async function runScaffoldPackageJson(manifest) {
  const dir = writeTree({ 'package.json': JSON.stringify(manifest, null, 2) }, 'engines-pin-');

  await ensureTargetOffline({ projectDir: dir });

  return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
}

describe('ensureTarget engines.node pin (framework SSOT, never ambient)', () => {
  test('fresh-app-gets-the-framework-pin', async () => {
    const frameworkMajor = String(parseInt(frameworkPackage.omega.functionsRuntime, 10));
    const written = await runScaffoldPackageJson({ name: 'pin-test-app' });

    assert.strictEqual(written.engines.node, frameworkMajor, `engines.node must be the framework's pinned runtime (${frameworkMajor}), independent of the node running the scaffold (${process.versions.node})`);
  });

  test('existing-engines-survive-untouched', async () => {
    const written = await runScaffoldPackageJson({ name: 'pin-test-app', engines: { node: '20' } });

    assert.strictEqual(written.engines.node, '20', 'a consumer-authored engines.node is never overwritten');
  });

  test('nvmrc-lockstep-fix-writes-the-same-major', async () => {
    // The nvmrc target check heals .nvmrc to `v<engines.node>/*`; with
    // engines stamped from the framework pin, both files must agree
    const frameworkMajor = String(parseInt(frameworkPackage.omega.functionsRuntime, 10));
    const written = await runScaffoldPackageJson({ name: 'pin-test-app' });

    assert.strictEqual(`v${written.engines.node}/*`, `v${frameworkMajor}/*`, '.nvmrc heal target (v<engines>/*) matches the framework pin');
  });
});
