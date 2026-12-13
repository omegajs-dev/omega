/**
 * Test: `bootOmega()` (test/lib/_boot-omega.js) boots the bundled fixture on
 * a scratch home of its own, so a suite process that calls it adds no line to
 * the brand list of the home it started with.
 *
 * Each case starts its own child process on a home folder of the case, seeded
 * with one brand line, so the machine's own list is never involved.
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const jetpack = require('fs-jetpack');
const { describe, test, mkTmp, runOk } = require('@omega.js/backend/test');

const BOOT_OMEGA = path.join(__dirname, '..', 'lib', '_boot-omega.js');

describe('bootOmega: the fixture boots on a scratch home', () => {
  test('a process that boots the fixture leaves its starting home\'s brand list as seeded', () => {
    const home = mkTmp('backend-boot-omega-home-');
    // The seeded brand's root is a folder that exists, so no registry write prunes its line.
    const SEEDED = `${JSON.stringify({ 'seeded-brand': { root: home, name: 'Seeded', url: null } })}\n`;
    jetpack.write(path.join(home, 'brands.json'), SEEDED);

    runOk(process.execPath, ['-e', `require(${JSON.stringify(BOOT_OMEGA)}).bootOmega();`], { env: { ...process.env, OMEGA_HOME: home } });

    assert.strictEqual(jetpack.read(path.join(home, 'brands.json')), SEEDED, 'the starting home\'s brand list is byte for byte as seeded');
  });
});
