// Build-layer tests for lib/sign-helpers/entitlements.js: defaults merge + plist render.

const path = require('path');
const fs   = require('fs');
const assert = require('node:assert/strict');
const { describe, test, steps, mkTmp } = require('@omega.js/desktop/test');

describe('entitlements: mac plist generation', () => {
  const step = steps();

  test('module exposes DEFAULT_MAC_ENTITLEMENTS + helpers', step(() => {
    const mod = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'sign-helpers', 'entitlements.js'));
    assert.strictEqual(typeof mod.DEFAULT_MAC_ENTITLEMENTS, 'object');
    assert.strictEqual(typeof mod.mergeMacEntitlements, 'function');
    assert.strictEqual(typeof mod.renderPlist, 'function');
    assert.strictEqual(typeof mod.writeMacEntitlements, 'function');
  }));

  test('defaults include the canonical hardened-runtime keys', step(() => {
    const { DEFAULT_MAC_ENTITLEMENTS } = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'sign-helpers', 'entitlements.js'));
    assert.strictEqual(DEFAULT_MAC_ENTITLEMENTS['com.apple.security.cs.allow-jit'], true);
    assert.strictEqual(DEFAULT_MAC_ENTITLEMENTS['com.apple.security.cs.disable-library-validation'], true);
    assert.strictEqual(DEFAULT_MAC_ENTITLEMENTS['com.apple.security.network.client'], true);
  }));

  test('mergeMacEntitlements: empty/missing overrides → defaults verbatim', step(() => {
    const { mergeMacEntitlements, DEFAULT_MAC_ENTITLEMENTS } = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'sign-helpers', 'entitlements.js'));
    assert.deepStrictEqual(mergeMacEntitlements(), DEFAULT_MAC_ENTITLEMENTS);
    assert.deepStrictEqual(mergeMacEntitlements({}), DEFAULT_MAC_ENTITLEMENTS);
    assert.deepStrictEqual(mergeMacEntitlements(null), DEFAULT_MAC_ENTITLEMENTS);
  }));

  test('mergeMacEntitlements: consumer override wins over default', step(() => {
    const { mergeMacEntitlements } = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'sign-helpers', 'entitlements.js'));
    const merged = mergeMacEntitlements({
      'com.apple.security.cs.allow-jit': false,
    });
    assert.strictEqual(merged['com.apple.security.cs.allow-jit'], false);
    assert.strictEqual(merged['com.apple.security.network.client'], true);   // default preserved
  }));

  test('mergeMacEntitlements: new key (not in defaults) added', step(() => {
    const { mergeMacEntitlements } = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'sign-helpers', 'entitlements.js'));
    const merged = mergeMacEntitlements({
      'com.apple.security.device.camera': true,
    });
    assert.strictEqual(merged['com.apple.security.device.camera'], true);
  }));

  test('mergeMacEntitlements: null/undefined value removes a default', step(() => {
    const { mergeMacEntitlements } = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'sign-helpers', 'entitlements.js'));
    const merged = mergeMacEntitlements({
      'com.apple.security.network.server': null,
    });
    assert.strictEqual('com.apple.security.network.server' in merged, false);
  }));

  test('renderPlist: outputs valid XML with declared DOCTYPE + dict', step(() => {
    const { renderPlist } = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'sign-helpers', 'entitlements.js'));
    const xml = renderPlist({
      'com.apple.security.cs.allow-jit': true,
      'com.apple.security.network.server': false,
    });
    assert.ok(xml.includes('<?xml version="1.0" encoding="UTF-8"?>'), `expected ${JSON.stringify(xml)} to include ${JSON.stringify('<?xml version="1.0" encoding="UTF-8"?>')}`);
    assert.ok(xml.includes('<!DOCTYPE plist'), `expected ${JSON.stringify(xml)} to include ${JSON.stringify('<!DOCTYPE plist')}`);
    assert.ok(xml.includes('<plist version="1.0">'), `expected ${JSON.stringify(xml)} to include ${JSON.stringify('<plist version="1.0">')}`);
    assert.ok(xml.includes('<key>com.apple.security.cs.allow-jit</key>'), `expected ${JSON.stringify(xml)} to include ${JSON.stringify('<key>com.apple.security.cs.allow-jit</key>')}`);
    assert.ok(xml.includes('<true/>'), `expected ${JSON.stringify(xml)} to include ${JSON.stringify('<true/>')}`);
    assert.ok(xml.includes('<key>com.apple.security.network.server</key>'), `expected ${JSON.stringify(xml)} to include ${JSON.stringify('<key>com.apple.security.network.server</key>')}`);
    assert.ok(xml.includes('<false/>'), `expected ${JSON.stringify(xml)} to include ${JSON.stringify('<false/>')}`);
    assert.match(xml, /<\/plist>\s*$/);
  }));

  test('writeMacEntitlements: writes to dist/config/entitlements.mac.plist', step(() => {
    const { writeMacEntitlements } = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'sign-helpers', 'entitlements.js'));
    const tmp = mkTmp('desktop-entitlements-');
    try {
      const written = writeMacEntitlements(tmp, { 'com.apple.security.cs.allow-jit': false });
      assert.strictEqual(written, path.join(tmp, 'config', 'entitlements.mac.plist'));
      const xml = fs.readFileSync(written, 'utf8');
      assert.ok(xml.includes('<key>com.apple.security.cs.allow-jit</key>'), `expected ${JSON.stringify(xml)} to include ${JSON.stringify('<key>com.apple.security.cs.allow-jit</key>')}`);
      assert.ok(xml.includes('<false/>'), `expected ${JSON.stringify(xml)} to include ${JSON.stringify('<false/>')}`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));
});
