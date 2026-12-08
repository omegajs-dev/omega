/**
 * email-providers.test.js: the ONE row per email provider.
 *
 * The backend's send, sync and prune paths and the manager's two marketing
 * services reach a provider through its role, so the rows are pinned here as
 * literal values: a row that drifts fails this file rather than quietly moving
 * every caller at once.
 */

const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const { EMAIL_PROVIDERS, emailProvider, emailProviderForRole } = require('../src/index.js');

const ROLES = ['campaigns', 'newsletter'];

const rows = () => Object.values(EMAIL_PROVIDERS);

describe('email-providers', () => {
  test('the rulings, row by row: the role each provider serves and the env key that turns it on', () => {
    const sendgrid = emailProvider('sendgrid');
    const beehiiv = emailProvider('beehiiv');

    assert.deepStrictEqual({ id: sendgrid.id, role: sendgrid.role, envKey: sendgrid.envKey }, { id: 'sendgrid', role: 'campaigns', envKey: 'SENDGRID_API_KEY' });
    assert.deepStrictEqual({ id: beehiiv.id, role: beehiiv.role, envKey: beehiiv.envKey }, { id: 'beehiiv', role: 'newsletter', envKey: 'BEEHIIV_API_KEY' });
    assert.deepStrictEqual(rows().map((row) => row.id).sort(), ['beehiiv', 'sendgrid']);
  });

  test('the fields each provider stores natively are the lists today', () => {
    // SendGrid keeps first/last name in its reserved contact columns; Beehiiv
    // tracks country and UTM source itself.
    assert.deepStrictEqual([...emailProvider('sendgrid').nativeFields].sort(), ['user_personal_name_first', 'user_personal_name_last']);
    assert.deepStrictEqual([...emailProvider('beehiiv').nativeFields].sort(), ['user_attribution_utm_source', 'user_personal_country']);
  });

  test('every row names the operations its role\'s callers use', () => {
    for (const row of rows()) {
      assert.ok(Array.isArray(row.operations) && row.operations.length > 0, `${row.id} lists its operations`);
      row.operations.forEach((name) => assert.strictEqual(typeof name, 'string', `${row.id} operation names are strings`));
    }
  });

  test('each role is served by exactly one provider, and the role lookup answers that row', () => {
    assert.deepStrictEqual([...new Set(rows().map((row) => row.role))].sort(), ROLES);

    for (const role of ROLES) {
      const serving = rows().filter((row) => row.role === role);

      assert.strictEqual(serving.length, 1, `${role} has one provider`);
      assert.strictEqual(emailProviderForRole(role), serving[0], `${role} answers its one row`);
    }
  });

  test('emailProvider() answers a known id with its row', () => {
    for (const row of rows()) {
      assert.strictEqual(emailProvider(row.id), row);
    }
  });

  test('an unknown id or role answers null', () => {
    assert.strictEqual(emailProvider('mailchimp'), null);
    assert.strictEqual(emailProvider(undefined), null);
    // A provider id is not a role word, and a role word is not a provider id
    assert.strictEqual(emailProviderForRole('sendgrid'), null);
    assert.strictEqual(emailProvider('campaigns'), null);
    assert.strictEqual(emailProviderForRole('transactional'), null);
    assert.strictEqual(emailProviderForRole(undefined), null);
    // A request names the provider, so an inherited property is never one
    assert.strictEqual(emailProvider('constructor'), null);
    assert.strictEqual(emailProviderForRole('__proto__'), null);
  });

  test('the rows are frozen: no caller can edit a provider at runtime', () => {
    assert.ok(Object.isFrozen(EMAIL_PROVIDERS));

    for (const row of rows()) {
      assert.ok(Object.isFrozen(row), `${row.id} is frozen`);
      assert.ok(Object.isFrozen(row.nativeFields), `${row.id}.nativeFields is frozen`);
      assert.ok(Object.isFrozen(row.operations), `${row.id}.operations is frozen`);
    }
  });
});
