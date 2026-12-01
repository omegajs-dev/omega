/**
 * email-providers.test.js: the ONE row per email provider.
 *
 * The backend's send, sync and prune paths and the manager's two marketing
 * services reach a provider through its role, so the rows are pinned here as
 * literal values: a row that drifts fails this file rather than quietly moving
 * every caller at once.
 */

const { describe, test, expect } = require('@omega.js/devkit/test');
const { EMAIL_PROVIDERS, emailProvider, emailProviderForRole } = require('../src/index.js');

const ROLES = ['campaigns', 'newsletter'];

const rows = () => Object.values(EMAIL_PROVIDERS);

describe('email-providers', () => {
  test('the rulings, row by row: the role each provider serves and the env key that turns it on', () => {
    const sendgrid = emailProvider('sendgrid');
    const beehiiv = emailProvider('beehiiv');

    expect({ id: sendgrid.id, role: sendgrid.role, envKey: sendgrid.envKey }).toStrictEqual({ id: 'sendgrid', role: 'campaigns', envKey: 'SENDGRID_API_KEY' });
    expect({ id: beehiiv.id, role: beehiiv.role, envKey: beehiiv.envKey }).toStrictEqual({ id: 'beehiiv', role: 'newsletter', envKey: 'BEEHIIV_API_KEY' });
    expect(rows().map((row) => row.id).sort()).toStrictEqual(['beehiiv', 'sendgrid']);
  });

  test('the fields each provider stores natively are the lists today', () => {
    // SendGrid keeps first/last name in its reserved contact columns; Beehiiv
    // tracks country and UTM source itself.
    expect([...emailProvider('sendgrid').nativeFields].sort()).toStrictEqual(['user_personal_name_first', 'user_personal_name_last']);
    expect([...emailProvider('beehiiv').nativeFields].sort()).toStrictEqual(['user_attribution_utm_source', 'user_personal_country']);
  });

  test('every row names the operations its role\'s callers use', () => {
    for (const row of rows()) {
      expect(Array.isArray(row.operations) && row.operations.length > 0, `${row.id} lists its operations`).toBeTruthy();
      row.operations.forEach((name) => expect(typeof name, `${row.id} operation names are strings`).toBe('string'));
    }
  });

  test('each role is served by exactly one provider, and the role lookup answers that row', () => {
    expect([...new Set(rows().map((row) => row.role))].sort()).toStrictEqual(ROLES);

    for (const role of ROLES) {
      const serving = rows().filter((row) => row.role === role);

      expect(serving.length, `${role} has one provider`).toBe(1);
      expect(emailProviderForRole(role), `${role} answers its one row`).toBe(serving[0]);
    }
  });

  test('emailProvider() answers a known id with its row', () => {
    for (const row of rows()) {
      expect(emailProvider(row.id)).toBe(row);
    }
  });

  test('an unknown id or role answers null', () => {
    expect(emailProvider('mailchimp')).toBe(null);
    expect(emailProvider(undefined)).toBe(null);
    // A provider id is not a role word, and a role word is not a provider id
    expect(emailProviderForRole('sendgrid')).toBe(null);
    expect(emailProvider('campaigns')).toBe(null);
    expect(emailProviderForRole('transactional')).toBe(null);
    expect(emailProviderForRole(undefined)).toBe(null);
    // A request names the provider, so an inherited property is never one
    expect(emailProvider('constructor')).toBe(null);
    expect(emailProviderForRole('__proto__')).toBe(null);
  });

  test('the rows are frozen: no caller can edit a provider at runtime', () => {
    expect(Object.isFrozen(EMAIL_PROVIDERS)).toBeTruthy();

    for (const row of rows()) {
      expect(Object.isFrozen(row), `${row.id} is frozen`).toBeTruthy();
      expect(Object.isFrozen(row.nativeFields), `${row.id}.nativeFields is frozen`).toBeTruthy();
      expect(Object.isFrozen(row.operations), `${row.id}.operations is frozen`).toBeTruthy();
    }
  });
});
