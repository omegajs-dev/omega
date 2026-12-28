/**
 * The users migration against @omega.js/account's schema: its backfill record,
 * validation, sentinel list and null-reset defaults are derived from that one
 * shape, so a field the schema declares is converged like every other. The
 * emulator cases fail without the firebase CLI or a JVM.
 */
const assert = require('node:assert/strict');
const { describe, test, before, after, needs } = require('@omega.js/devkit/test');
const { resolveAccount } = require('@omega.js/account');

const { DEFAULT_USER, RESET_DEFAULTS } = require('../../../src/services/migrations/lib/user-schema.js');
const { startProjects } = require('../../lib/emulator-projects.js');
const { brandConfig, runService, projectWith, convergedUser } = require('../../lib/migrations-fixtures.js');

/** Every dotted path to a value that is not a plain object: the record's SHAPE. */
function leafPaths(record, prefix = '') {
  return Object.entries(record).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return value && typeof value === 'object' && !Array.isArray(value) ? leafPaths(value, path) : [path];
  });
}

describe('migrations-account-schema', () => {
  test('users: the backfill record has exactly the account schema\'s shape', () => {
    assert.deepStrictEqual(leafPaths(DEFAULT_USER).sort(), leafPaths(resolveAccount({})).sort());
  });

  test('users: the null-reset defaults are the schema\'s non-nullable numbers, booleans and timestamps, and the open maps at the top', () => {
    const schemaPaths = new Set(leafPaths(resolveAccount({})));
    const isMap = (path) => typeof RESET_DEFAULTS[path] === 'object';

    assert.deepStrictEqual(Object.keys(RESET_DEFAULTS).filter((path) => !isMap(path) && !schemaPaths.has(path)), []);
    assert.deepStrictEqual(Object.entries(RESET_DEFAULTS).filter(([path]) => isMap(path)), [['owns', {}], ['connections', {}], ['trackingConsent', {}]]);
    assert.strictEqual(RESET_DEFAULTS['subscription.discount.percent'], 0);
    assert.strictEqual(RESET_DEFAULTS['subscription.discount.valid'], false);
    assert.strictEqual(RESET_DEFAULTS['personal.birthday.timestamp'], '1970-01-01T00:00:00.000Z');
    for (const path of ['personal.gender', 'subscription.status', 'subscription.product.id', 'consent.legal.status', 'affiliate.referrals']) {
      assert.strictEqual(path in RESET_DEFAULTS, false, `${path} is never reset from null`);
    }
  });

  describe('on the emulators', { skip: needs('firebase', 'java') }, () => {
    let google;
    before(async () => { google = await startProjects('account-schema'); });
    after(() => google?.stop());

    test('users: every account-schema field is validated and sentinel-normalized, location.postalCode and street included', async () => {
      const location = { country: null, region: null, city: null, postalCode: null, street: null };
      const sentinels = convergedUser('uid-1');
      sentinels.personal.location = { ...location, postalCode: 'Unknown', street: '' };
      const wrongType = convergedUser('uid-2');
      wrongType.personal.location = { ...location, postalCode: 12345 };
      const project = await projectWith(google, { 'users/uid-1': sentinels, 'users/uid-2': wrongType }, ['uid-1', 'uid-2']);

      const result = await runService(brandConfig(), { project, options: { migration: 'users', execute: true } });

      assert.deepStrictEqual(project.writes(), ['users/uid-1']);
      const wanted = convergedUser('uid-1');
      wanted.personal.location = location;
      assert.deepStrictEqual(await project.read('users/uid-1'), wanted);
      assert.deepStrictEqual(result.output.users.invalidDocIds, ['uid-2']);
    });

    test('users: a null number resets to its schema default, a null status stays null and fails validation', async () => {
      const data = convergedUser();
      data.subscription.discount.percent = null;
      data.subscription.status = null;
      const project = await projectWith(google, { 'users/uid-1': data }, ['uid-1']);

      const result = await runService(brandConfig(), { project, options: { migration: 'users', execute: true } });

      assert.deepStrictEqual(project.writes(), ['users/uid-1']);
      const { subscription } = await project.read('users/uid-1');
      assert.strictEqual(subscription.discount.percent, 0);
      assert.strictEqual(subscription.status, null);
      assert.deepStrictEqual(result.output.users.invalidDocIds, ['uid-1']);
    });
  });
});
