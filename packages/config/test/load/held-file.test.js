/**
 * held-file.js: the one function that finds a kept file (a key file, a sign-in, a
 * certificate) by the `heldAt` of its row in the env schema. It answers the file at the
 * strongest level that holds it, and where a new one goes: the company's folder, so its
 * brands share it, else the brand's. A level the row does not name is never asked.
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, writeTree, captureConsole } = require('@omega.js/devkit/test');
const path = require('node:path');

const { heldFile, heldParts } = require('../../src/index.js');
const { ownHome } = require('../lib/_machine-home.js');

const SIGN_IN = path.join('.omega', 'auth', 'google-tokens.json');
const SERVICE_ACCOUNT = path.join('.omega', 'secrets', 'service-account.json');

/** The root of each level, `held` naming the files that sit in it: `{ target, brand, company }`. */
function stage(held) {
  const files = Object.entries(held).flatMap(([level, names]) => names.map((name) => [path.join(level, name), 'x']));
  const root = writeTree(Object.fromEntries(files), 'omega-config-held-');

  return { targetRoot: path.join(root, 'target'), brandRoot: path.join(root, 'brand'), companyRoot: path.join(root, 'company') };
}

describe('held-file', () => {
  test('a file the brand and its company both hold is the brand\'s, and one the company alone holds is the company\'s', () => {
    const both = stage({ brand: [SIGN_IN], company: [SIGN_IN] });
    const shared = stage({ company: [SIGN_IN] });
    const placesOf = ({ brandRoot, companyRoot }) => [brandRoot, companyRoot].map((root) => path.join(root, SIGN_IN));

    const [ofBrand] = placesOf(both);
    assert.deepStrictEqual(heldFile('GOOGLE_SIGN_IN', both), { path: ofBrand, level: 'brand', home: ofBrand, places: placesOf(both) });

    const [, ofCompany] = placesOf(shared);
    assert.deepStrictEqual(heldFile('GOOGLE_SIGN_IN', shared), { path: ofCompany, level: 'company', home: ofCompany, places: placesOf(shared) });
  });

  // No company root is handed in: the lookup finds the company from the brand
  test('a file no level holds goes to the company\'s folder, or to the brand\'s with no company on this machine', (t) => {
    captureConsole(t, ['warn']);
    const root = writeTree({
      'parent/config/omega.json5': `{ brand: { id: 'acme-co' }, company: { id: 'self' } }`,
      'parent/company/config/omega.json5': '{}',
      'brand/config/omega.json5': `{ brand: { id: 'acme' }, company: { id: 'acme-co' } }`,
      'ghost/config/omega.json5': `{ brand: { id: 'ghost' }, company: { id: 'ghost-co' } }`,
    }, 'omega-config-held-new-');
    const { env } = ownHome({
      home: path.join(root, 'home'),
      parent: { id: 'acme-co', root: path.join(root, 'parent'), name: 'Acme Co', url: 'https://acme.test' },
    });
    const newFile = (name, options) => {
      const { path: found, level, home } = heldFile('GOOGLE_SIGN_IN', { brandRoot: path.join(root, name), env, ...options });
      return { found, level, home };
    };

    assert.deepStrictEqual(newFile('brand'), { found: null, level: null, home: path.join(root, 'parent', 'company', SIGN_IN) });
    assert.deepStrictEqual(newFile('ghost'), { found: null, level: null, home: path.join(root, 'ghost', SIGN_IN) });
    assert.deepStrictEqual(newFile('brand', { companyRoot: null }), { found: null, level: null, home: path.join(root, 'brand', SIGN_IN) });
  });

  test('a service account in the company\'s folder alone is never found, and the target\'s own wins over the brand\'s', () => {
    const foreign = stage({ company: [SERVICE_ACCOUNT] });
    const inTarget = path.join(foreign.targetRoot, 'service-account.json');
    const inBrand = path.join(foreign.brandRoot, SERVICE_ACCOUNT);
    assert.deepStrictEqual(heldFile('OMEGA_SERVICE_ACCOUNT_JSON', foreign), { path: null, level: null, home: inBrand, places: [inTarget, inBrand] });

    const both = stage({ target: ['service-account.json'], brand: [SERVICE_ACCOUNT] });
    const { path: found, level } = heldFile('OMEGA_SERVICE_ACCOUNT_JSON', both);
    assert.deepStrictEqual({ found, level }, { found: path.join(both.targetRoot, 'service-account.json'), level: 'target' });
  });

  test('a blank of the path with no value throws naming the row and the blank, and so does a row that keeps no file', () => {
    const roots = stage({ brand: [SIGN_IN] });

    assert.throws(() => heldFile('APPLE_PROFILE', { ...roots, parts: { brandId: 'acme', type: 'MAC_APP_DISTRIBUTION' } }), { message: 'APPLE_PROFILE: no value for {platform}' });
    assert.throws(() => heldFile('CSC_INSTALLER_LINK', roots), { message: /CSC_INSTALLER_LINK/ });
  });

  test('a file kept on this computer is the one in OMEGA\'s folder there, whatever a brand and its company hold, and follows OMEGA_HOME', () => {
    const kept = path.join('push-keys', 'acme-co.json');
    const roots = stage({ brand: [kept], company: [kept] });
    const home = writeTree({ [kept]: '{}' }, 'omega-config-held-machine-');
    const find = (omegaHome, options) => heldFile('APPLE_PUSH_KEY_COPY', { env: ownEnv({ OMEGA_HOME: omegaHome }), parts: { companyId: 'acme-co' }, ...options });

    const file = path.join(home, kept);
    const { path: found, level, home: written } = find(home, roots);
    assert.deepStrictEqual({ found, level, written }, { found: file, level: 'machine', written: file });

    // An installed app has no brand folder, and another home holds none yet
    const empty = mkTmp('omega-config-held-machine-empty-');
    const fresh = find(empty);
    assert.deepStrictEqual({ found: fresh.path, written: fresh.home }, { found: null, written: path.join(empty, kept) });

    assert.throws(() => find(home, { parts: {} }), { message: /APPLE_PUSH_KEY_COPY.*\{companyId\}/ });
  });

  test('heldParts reads the id back off the name of a downloaded key, and off no other name', () => {
    assert.deepStrictEqual(heldParts('APPLE_PUSH_KEY_SANDBOX', 'AuthKey_ABC123DEFG.p8'), { keyId: 'ABC123DEFG' });

    // The last two are a second download of one file, and one the browser has not finished
    for (const name of ['AuthKey_.p8', 'key.p8', 'AuthKey_ABC123DEFG (1).p8', 'AuthKey_ABC123DEFG.p8.crdownload']) {
      assert.strictEqual(heldParts('APPLE_PUSH_KEY_SANDBOX', name), null, name);
    }
  });
});
