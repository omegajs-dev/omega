// Build-layer tests for src/utils/electron-node-version.js: resolves the Node.js major
// version Electron's bundled runtime ships with by querying the electron releases feed.
//
// Network-dependent: skipped if OMEGA_TEST_OFFLINE=true.

const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/desktop/test');

describe('electron-node-version: resolve bundled Node from electron version', () => {
  const step = steps();

  test('module exports the expected surface', step(() => {
    const mod = require(path.join(__dirname, '..', '..', '..', 'dist', 'utils', 'electron-node-version.js'));
    assert.strictEqual(typeof mod.resolveNodeMajorForElectron, 'function');
    assert.strictEqual(typeof mod.fetchReleases, 'function');
  }));

  test('resolveNodeMajorForElectron(null) returns null', step(async () => {
    const { resolveNodeMajorForElectron } = require(path.join(__dirname, '..', '..', '..', 'dist', 'utils', 'electron-node-version.js'));
    const result = await resolveNodeMajorForElectron(null);
    assert.strictEqual(result, null);
  }));

  test('resolveNodeMajorForElectron("^41.0.0") returns 24 (real lookup)', step(async (t) => {
    if (process.env.OMEGA_TEST_OFFLINE === 'true') return t.skip('offline mode');
    const { resolveNodeMajorForElectron } = require(path.join(__dirname, '..', '..', '..', 'dist', 'utils', 'electron-node-version.js'));
    const result = await resolveNodeMajorForElectron('^41.0.0');
    assert.strictEqual(String(result), '24');
  }));

  test('resolveNodeMajorForElectron("^999.0.0") returns null (no match)', step(async (t) => {
    if (process.env.OMEGA_TEST_OFFLINE === 'true') return t.skip('offline mode');
    const { resolveNodeMajorForElectron } = require(path.join(__dirname, '..', '..', '..', 'dist', 'utils', 'electron-node-version.js'));
    const result = await resolveNodeMajorForElectron('^999.0.0');
    assert.strictEqual(result, null);
  }));
});
