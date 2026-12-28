/**
 * push-keys.js: where a push key is found and where this computer keeps its own copy. A key is
 * the brand's, else its company's, by its id in the `.env`; the copy is one file for a whole
 * company, which every app of it on this computer reads.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, mkTmp, ownEnv, writeTree } = require('@omega.js/devkit/test');
const { companyBrandId } = require('@omega.js/config');

const { mintPushKey } = require('../../src/test/apns-server.js');
const { findPushKey, computerPushKeys } = require('../../src/push-keys.js');

const KEY_ID = 'ABC123DEFG';
const TEAM_ID = 'TEAMTEST12';
const KEY_FILE = path.join('.omega', 'certificates', 'apple', `AuthKey_${KEY_ID}.p8`);

/** Two brands and their company, the named ones with the key's file: `find(brand, env)` looks from one of the brands. */
function stage(holders) {
  const { key } = mintPushKey();
  const root = writeTree({ 'company/.env': '', 'phone/.env': '', 'watch/.env': '', ...Object.fromEntries(holders.map((level) => [path.join(level, KEY_FILE), key])) }, 'omega-push-keys-');
  const fileOf = (level) => path.join(root, level, KEY_FILE);
  const find = (brand, ids = { APPLE_PUSH_KEY_ID_SANDBOX: KEY_ID }) => findPushKey({
    environment: 'sandbox',
    brandRoot: path.join(root, brand),
    companyRoot: path.join(root, 'company'),
    env: ownEnv({ APPLE_PUSH_KEY_ID_SANDBOX: undefined, APPLE_TEAM_ID: TEAM_ID, ...ids }),
  });

  return { fileOf, find };
}

describe('push-keys', () => {
  test('a key both hold is the brand\'s, and one the company alone holds serves each of its brands', () => {
    const { fileOf, find } = stage(['phone', 'company']);

    assert.deepStrictEqual(find('phone'), { keyId: KEY_ID, teamId: TEAM_ID, path: fileOf('phone'), level: 'brand', places: ['phone', 'company'].map(fileOf) });
    assert.deepStrictEqual(find('watch'), { keyId: KEY_ID, teamId: TEAM_ID, path: fileOf('company'), level: 'company', places: ['watch', 'company'].map(fileOf) });
  });

  test('with no id there is no file to look for: no path, and the two folders a key belongs in', () => {
    const { fileOf, find } = stage(['phone', 'company']);
    const { path: found, level, places } = find('phone', {});

    assert.deepStrictEqual({ found, level }, { found: null, level: null });
    assert.deepStrictEqual([...places].sort(), ['company', 'phone'].map((holder) => path.dirname(fileOf(holder))));
  });

  test('two brands of one company and its own brand read and write one file on this computer, and a brand of no company one of its own', () => {
    const env = ownEnv({ OMEGA_HOME: mkTmp('omega-push-keys-home-') });
    const copyOf = (config) => computerPushKeys(companyBrandId(config), { env });
    const [phone, watch, own, alone] = [
      { brand: { id: 'acme-phone' }, company: { id: 'acme-co' } },
      { brand: { id: 'acme-watch' }, company: { id: 'acme-co' } },
      { brand: { id: 'acme-co' }, company: { id: 'self' } },
      { brand: { id: 'solo' }, company: { id: null } },
    ].map(copyOf);
    const held = (keyId) => ({ key: mintPushKey().key, keyId, teamId: TEAM_ID });
    const [sandbox, production] = [held(KEY_ID), held('PRODKEY123')];

    phone.write({ sandbox });
    own.write({ production });

    assert.deepStrictEqual([phone, watch, own].map((copy) => copy.read()), Array(3).fill({ sandbox, production }));
    assert.deepStrictEqual([watch, alone].map(({ file }) => path.relative(env.OMEGA_HOME, file)), ['acme-co', 'solo'].map((id) => path.join('push-keys', `${id}.json`)));
  });
});
