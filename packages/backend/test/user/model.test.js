/**
 * Test: the backend's User (services/user.js installs its generators)
 * Unit tests for User schema-driven normalization
 *
 * Tests the declarative schema resolver: defaults, passthrough, templates, type coercion
 */
const { User } = require('../../dist/omega/helpers/account.js');
const { bootOmega } = require('../lib/_boot-omega.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

// A real boot installs the backend's generators on User, once
let booted = false;

function createUser(settings) {
  if (!booted) {
    bootOmega();
    booted = true;
  }

  return new User(settings).toJSON();
}

describe('User() schema resolver', () => {
  // ─── Empty / new user ───
  test('empty-settings-gets-all-defaults', async () => {
    const user = createUser({});

    // Auth
    assert.strictEqual(user.auth.uid, null, 'auth.uid should be null');
    assert.strictEqual(user.auth.email, null, 'auth.email should be null');
    assert.strictEqual(user.auth.temporary, false, 'auth.temporary should be false');

    // Subscription
    assert.strictEqual(user.subscription.product.id, 'basic', 'subscription.product.id should be basic');
    assert.strictEqual(user.subscription.product.name, 'Basic', 'subscription.product.name should be Basic');
    assert.strictEqual(user.subscription.status, 'active', 'subscription.status should be active');
    assert.strictEqual(user.subscription.trial.claimed, false, 'subscription.trial.claimed should be false');
    assert.strictEqual(user.subscription.cancellation.pending, false, 'subscription.cancellation.pending should be false');

    // Timestamps should exist
    assert.ok(user.subscription.expires.timestamp, 'subscription.expires.timestamp should exist');
    assert.strictEqual(typeof user.subscription.expires.timestampUNIX, 'number', 'subscription.expires.timestampUNIX should be number');

    // Roles
    assert.strictEqual(user.roles.admin, false, 'roles.admin should be false');
    assert.strictEqual(user.roles.betaTester, false, 'roles.betaTester should be false');
    assert.strictEqual(user.roles.developer, false, 'roles.developer should be false');

    // Flags
    assert.strictEqual(user.flags.signupProcessed, false, 'flags.signupProcessed should be false');

    // Affiliate
    assert.strictEqual(typeof user.affiliate.code, 'string', 'affiliate.code should be string');
    assert.ok(user.affiliate.code.length > 0, 'affiliate.code should not be empty');
    assert.ok(Array.isArray(user.affiliate.referrals), 'affiliate.referrals should be array');

    // Metadata
    assert.ok(user.metadata.updated.timestamp, 'metadata.updated.timestamp should exist');
    assert.ok(user.metadata.created.timestamp, 'metadata.created.timestamp should exist');
    assert.strictEqual(user.activity.geolocation.latitude, 0, 'geolocation.latitude should be 0');
    assert.strictEqual(user.activity.geolocation.longitude, 0, 'geolocation.longitude should be 0');
    assert.strictEqual(user.activity.client.mobile, false, 'client.mobile should be false');

    // API keys
    assert.strictEqual(typeof user.api.clientId, 'string', 'api.clientId should be string');
    assert.ok(user.api.clientId.length > 0, 'api.clientId should not be empty');
    assert.strictEqual(typeof user.api.privateKey, 'string', 'api.privateKey should be string');
    assert.ok(user.api.privateKey.length > 0, 'api.privateKey should not be empty');

    // Usage: no counters until a feature is consumed, and the override
    // map the schema always declares
    assert.deepStrictEqual(user.usage, { overrides: {} }, 'usage should hold only the empty override map by default');

    // Personal
    assert.strictEqual(user.personal.name.first, null, 'personal.name.first should be null');
    assert.strictEqual(user.personal.name.last, null, 'personal.name.last should be null');
    assert.strictEqual(user.personal.telephone.countryCode, 0, 'telephone.countryCode should be 0');

    // Connections
    assert.deepStrictEqual(user.connections, {}, 'connections should be empty object');

    // Attribution
    assert.strictEqual(user.attribution.affiliate.code, null, 'attribution.affiliate.code should be null');
    assert.deepStrictEqual(user.attribution.first.tags, {}, 'attribution.first.tags should be empty object');
    assert.deepStrictEqual(user.attribution.first.clickIds, {}, 'attribution.first.clickIds should be empty object');
    assert.strictEqual(user.attribution.last.referrer, null, 'attribution.last.referrer should be null');
  });

  test('undefined-settings-gets-all-defaults', async () => {
    const user = createUser(undefined);

    assert.strictEqual(user.auth.uid, null, 'auth.uid should be null');
    assert.strictEqual(user.subscription.product.id, 'basic', 'subscription.product.id should be basic');
    assert.strictEqual(user.roles.admin, false, 'roles.admin should be false');
  });

  // ─── Preserving real user data ───
  test('real-data-takes-precedence-over-defaults', async () => {
    const user = createUser({
      auth: { uid: 'user123', email: 'test@test.com', temporary: true },
      subscription: { product: { id: 'pro', name: 'Pro' }, status: 'cancelled' },
      roles: { admin: true, betaTester: true, developer: false },
      personal: { name: { first: 'Ian', last: 'W' } },
    });

    assert.strictEqual(user.auth.uid, 'user123', 'auth.uid should be preserved');
    assert.strictEqual(user.auth.email, 'test@test.com', 'auth.email should be preserved');
    assert.strictEqual(user.auth.temporary, true, 'auth.temporary should be preserved');
    assert.strictEqual(user.subscription.product.id, 'pro', 'subscription.product.id should be preserved');
    assert.strictEqual(user.subscription.status, 'cancelled', 'subscription.status should be preserved');
    assert.strictEqual(user.roles.admin, true, 'roles.admin should be preserved');
    assert.strictEqual(user.personal.name.first, 'Ian', 'personal.name.first should be preserved');
  });

  // ─── $passthrough: connections ───
  test('connections-passthrough-preserves-provider-data', async () => {
    const googleToken = {
      access_token: 'ya29.xxx',
      refresh_token: '1//xxx',
      expiry_date: 1700000000,
    };
    const msToken = {
      access_token: 'eyJ.xxx',
      refresh_token: 'M.xxx',
    };

    const user = createUser({
      connections: {
        google: {
          'google-sub-1': {
            token: googleToken,
            identity: { id: 'google-sub-1', email: 'g@gmail.com', name: 'Test' },
          },
        },
        microsoft: {
          'ms-1': {
            token: msToken,
            identity: { id: 'ms-1' },
          },
        },
      },
    });

    assert.strictEqual(user.connections.google['google-sub-1'].token.access_token, 'ya29.xxx', 'google access_token preserved');
    assert.strictEqual(user.connections.google['google-sub-1'].token.refresh_token, '1//xxx', 'google refresh_token preserved');
    assert.strictEqual(user.connections.google['google-sub-1'].identity.email, 'g@gmail.com', 'google identity preserved');
    assert.strictEqual(user.connections.microsoft['ms-1'].token.access_token, 'eyJ.xxx', 'microsoft token preserved');
  });

  test('connections-empty-when-not-provided', async () => {
    const user = createUser({});
    assert.deepStrictEqual(user.connections, {}, 'connections should be empty object when not provided');
  });

  // ─── $passthrough: roles (with defined defaults) ───
  test('roles-passthrough-preserves-custom-roles', async () => {
    const user = createUser({
      roles: { admin: true, customRole: true, moderator: false },
    });

    assert.strictEqual(user.roles.admin, true, 'admin should be true');
    assert.strictEqual(user.roles.customRole, true, 'customRole should be preserved');
    assert.strictEqual(user.roles.moderator, false, 'moderator should be preserved');
    assert.strictEqual(user.roles.betaTester, false, 'betaTester should get default');
    assert.strictEqual(user.roles.developer, false, 'developer should get default');
  });

  // ─── $passthrough: flags (with defined defaults) ───
  test('flags-passthrough-preserves-custom-flags', async () => {
    const user = createUser({
      flags: { signupProcessed: true, featureX: true, betaOptIn: false },
    });

    assert.strictEqual(user.flags.signupProcessed, true, 'signupProcessed preserved');
    assert.strictEqual(user.flags.featureX, true, 'featureX preserved');
    assert.strictEqual(user.flags.betaOptIn, false, 'betaOptIn preserved');
  });

  // ─── $template: usage with dynamic keys ───
  test('usage-template-preserves-dynamic-keys', async () => {
    const user = createUser({
      usage: {
        requests: { monthly: 10, total: 100, last: { timestamp: '2025-01-01T00:00:00.000Z', timestampUNIX: 1735689600 } },
        emails: { monthly: 5, total: 50, last: { timestamp: '2025-01-02T00:00:00.000Z', timestampUNIX: 1735776000 } },
        sends: { monthly: 3, total: 30 },
      },
    });

    // Defined key (requests)
    assert.strictEqual(user.usage.requests.monthly, 10, 'requests.monthly preserved');
    assert.strictEqual(user.usage.requests.total, 100, 'requests.total preserved');
    assert.strictEqual(user.usage.requests.last.timestamp, '2025-01-01T00:00:00.000Z', 'requests.last.timestamp preserved');

    // Dynamic key (emails): full data
    assert.strictEqual(user.usage.emails.monthly, 5, 'emails.monthly preserved');
    assert.strictEqual(user.usage.emails.total, 50, 'emails.total preserved');
    assert.strictEqual(user.usage.emails.last.timestamp, '2025-01-02T00:00:00.000Z', 'emails.last.timestamp preserved');

    // Dynamic key (sends): partial data, template fills in missing
    assert.strictEqual(user.usage.sends.monthly, 3, 'sends.monthly preserved');
    assert.strictEqual(user.usage.sends.total, 30, 'sends.total preserved');
    assert.ok(user.usage.sends.last.timestamp, 'sends.last.timestamp defaulted');
    assert.strictEqual(typeof user.usage.sends.last.timestampUNIX, 'number', 'sends.last.timestampUNIX defaulted to number');
  });

  test('usage-empty-when-no-keys-provided', async () => {
    const user = createUser({});

    assert.deepStrictEqual(user.usage, { overrides: {} }, 'usage should hold only the override map when no counters are provided');
  });

  // ─── $passthrough: touch tags + clickIds ───
  test('touch-passthrough-preserves-all-tags-and-click-ids', async () => {
    const user = createUser({
      attribution: {
        first: {
          tags: { utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'summer' },
          clickIds: { gclid: 'G1', gbraid: 'GB1' },
          referrer: 'https://google.com/',
          timestamp: '2025-06-01T00:00:00.000Z',
        },
        last: {
          tags: { utm_source: 'meta' },
          clickIds: { fbclid: 'FB9' },
          timestamp: '2025-08-01T00:00:00.000Z',
        },
      },
    });

    assert.strictEqual(user.attribution.first.tags.utm_source, 'google', 'first-touch utm source preserved');
    assert.strictEqual(user.attribution.first.tags.utm_medium, 'cpc', 'first-touch utm medium preserved');
    assert.strictEqual(user.attribution.first.tags.utm_campaign, 'summer', 'first-touch utm campaign preserved');
    assert.strictEqual(user.attribution.first.clickIds.gclid, 'G1', 'first-touch click id preserved');
    assert.strictEqual(user.attribution.first.clickIds.gbraid, 'GB1', 'every click id in the family passes through');
    assert.strictEqual(user.attribution.first.referrer, 'https://google.com/', 'first-touch referrer preserved');
    assert.strictEqual(user.attribution.first.timestamp, '2025-06-01T00:00:00.000Z', 'first-touch timestamp preserved');
    assert.strictEqual(user.attribution.last.tags.utm_source, 'meta', 'last-touch utm source preserved');
    assert.strictEqual(user.attribution.last.clickIds.fbclid, 'FB9', 'last-touch click id preserved');
    assert.strictEqual(user.attribution.last.timestamp, '2025-08-01T00:00:00.000Z', 'last-touch timestamp preserved');
  });

  // ─── Type coercion ───
  test('coerces-number-from-string', async () => {
    const user = createUser({
      activity: { geolocation: { latitude: '42.5', longitude: '-73.2' } },
      personal: { telephone: { countryCode: '44', national: '7911123456' } },
    });

    assert.strictEqual(user.activity.geolocation.latitude, 42.5, 'string "42.5" coerced to number');
    assert.strictEqual(user.activity.geolocation.longitude, -73.2, 'string "-73.2" coerced to number');
    assert.strictEqual(user.personal.telephone.countryCode, 44, 'string "44" coerced to number');
  });

  test('coerces-boolean-from-number', async () => {
    const user = createUser({
      auth: { temporary: 1 },
      activity: { client: { mobile: 0 } },
    });

    assert.strictEqual(user.auth.temporary, true, '1 coerced to true');
    assert.strictEqual(user.activity.client.mobile, false, '0 coerced to false');
  });

  test('coerces-boolean-from-string', async () => {
    const user = createUser({
      auth: { temporary: 'true' },
      roles: { admin: 'false' },
    });

    assert.strictEqual(user.auth.temporary, true, '"true" coerced to true');
    assert.strictEqual(user.roles.admin, false, '"false" coerced to false');
  });

  test('invalid-coercion-falls-back-to-default', async () => {
    const user = createUser({
      activity: { geolocation: { latitude: 'not-a-number', longitude: undefined } },
      personal: { telephone: { national: 'abc' } },
    });

    assert.strictEqual(user.activity.geolocation.latitude, 0, 'invalid string falls back to default 0');
    assert.strictEqual(user.activity.geolocation.longitude, 0, 'undefined falls back to default 0');
    assert.strictEqual(user.personal.telephone.national, 0, 'non-numeric string falls back to default 0');
  });

  // ─── Nullable fields ───
  test('nullable-fields-preserve-null', async () => {
    const user = createUser({
      auth: { uid: null, email: null },
      personal: { name: { first: null, last: null }, gender: null },
      activity: { geolocation: { ip: null, country: null } },
    });

    assert.strictEqual(user.auth.uid, null, 'null uid preserved');
    assert.strictEqual(user.auth.email, null, 'null email preserved');
    assert.strictEqual(user.personal.name.first, null, 'null first name preserved');
    assert.strictEqual(user.personal.gender, null, 'null gender preserved');
    assert.strictEqual(user.activity.geolocation.ip, null, 'null ip preserved');
  });

  test('non-nullable-fields-replace-null-with-default', async () => {
    const user = createUser({
      auth: { temporary: null },
      roles: { admin: null },
      activity: { geolocation: { latitude: null } },
    });

    // These are non-nullable, so null should be replaced with the schema default
    assert.strictEqual(user.auth.temporary, false, 'null temporary replaced with false');
    assert.strictEqual(user.roles.admin, false, 'null admin replaced with false');
    assert.strictEqual(user.activity.geolocation.latitude, 0, 'null latitude replaced with 0');
  });

  // ─── Fragmented / incomplete users ───
  test('partial-subscription-fills-missing-fields', async () => {
    const user = createUser({
      subscription: { product: { id: 'premium' } },
    });

    assert.strictEqual(user.subscription.product.id, 'premium', 'provided id preserved');
    assert.strictEqual(user.subscription.product.name, 'Basic', 'missing name gets default');
    assert.strictEqual(user.subscription.status, 'active', 'missing status gets default');
    assert.strictEqual(user.subscription.trial.claimed, false, 'missing trial.claimed gets default');
    assert.ok(user.subscription.expires.timestamp, 'missing expires gets default timestamp');
  });

  test('partial-activity-fills-missing-fields', async () => {
    const user = createUser({
      activity: { geolocation: { country: 'US' } },
    });

    assert.strictEqual(user.activity.geolocation.country, 'US', 'provided country preserved');
    assert.strictEqual(user.activity.geolocation.ip, null, 'missing ip defaults to null');
    assert.strictEqual(user.activity.geolocation.latitude, 0, 'missing latitude defaults to 0');
    assert.ok(user.metadata.updated.timestamp, 'missing updated gets default');
    assert.ok(user.metadata.created.timestamp, 'missing created gets default');
  });

  test('deeply-nested-partial-payment-fills-correctly', async () => {
    const user = createUser({
      subscription: {
        payment: { provider: 'stripe', resourceId: 'sub_123' },
      },
    });

    assert.strictEqual(user.subscription.payment.provider, 'stripe', 'provider preserved');
    assert.strictEqual(user.subscription.payment.orderId, null, 'missing orderId defaults to null');
    assert.strictEqual(user.subscription.payment.resourceId, 'sub_123', 'resourceId preserved');
    assert.strictEqual(user.subscription.payment.frequency, null, 'missing frequency defaults to null');
    assert.ok(user.subscription.payment.startDate.timestamp, 'missing startDate gets default');
    assert.strictEqual(user.subscription.payment.updatedBy.event.name, null, 'missing event.name defaults to null');
  });

  // ─── Top-level structure ───
  test('all-top-level-keys-present', async () => {
    const user = createUser({});
    const expectedKeys = [
      'auth', 'subscription', 'roles', 'flags', 'affiliate',
      'activity', 'api', 'owns', 'usage', 'personal', 'connections', 'attribution', 'trackingConsent', 'consent', 'metadata',
    ];

    for (const key of expectedKeys) {
      assert.ok(key in user, `Top-level key "${key}" should exist`);
    }
  });

  test('no-extra-top-level-keys', async () => {
    const user = createUser({});
    const expectedKeys = [
      'auth', 'subscription', 'roles', 'flags', 'affiliate',
      'activity', 'api', 'owns', 'usage', 'personal', 'connections', 'attribution', 'trackingConsent', 'consent', 'metadata',
    ];

    for (const key of Object.keys(user)) {
      assert.ok(expectedKeys.includes(key), `Unexpected top-level key "${key}"`);
    }
  });

  // ─── Consent (legal + marketing) ───
  test('consent-defaults-revoked-with-null-leaves', async () => {
    const user = createUser({});

    // Legal
    assert.strictEqual(user.consent.legal.status, 'revoked', 'consent.legal.status defaults to revoked');
    assert.strictEqual(user.consent.legal.grantedAt.timestamp, null, 'legal.grantedAt.timestamp defaults to null');
    assert.strictEqual(user.consent.legal.grantedAt.timestampUNIX, null, 'legal.grantedAt.timestampUNIX defaults to null');
    assert.strictEqual(user.consent.legal.grantedAt.source, null, 'legal.grantedAt.source defaults to null');
    assert.strictEqual(user.consent.legal.grantedAt.ip, null, 'legal.grantedAt.ip defaults to null');
    assert.strictEqual(user.consent.legal.grantedAt.text, null, 'legal.grantedAt.text defaults to null');

    // Marketing
    assert.strictEqual(user.consent.marketing.status, 'revoked', 'consent.marketing.status defaults to revoked');
    assert.strictEqual(user.consent.marketing.grantedAt.timestamp, null, 'marketing.grantedAt.timestamp defaults to null');
    assert.strictEqual(user.consent.marketing.grantedAt.timestampUNIX, null, 'marketing.grantedAt.timestampUNIX defaults to null');
    assert.strictEqual(user.consent.marketing.grantedAt.source, null, 'marketing.grantedAt.source defaults to null');
    assert.strictEqual(user.consent.marketing.grantedAt.ip, null, 'marketing.grantedAt.ip defaults to null');
    assert.strictEqual(user.consent.marketing.grantedAt.text, null, 'marketing.grantedAt.text defaults to null');
    assert.strictEqual(user.consent.marketing.revokedAt.timestamp, null, 'marketing.revokedAt.timestamp defaults to null');
    assert.strictEqual(user.consent.marketing.revokedAt.timestampUNIX, null, 'marketing.revokedAt.timestampUNIX defaults to null');
    assert.strictEqual(user.consent.marketing.revokedAt.source, null, 'marketing.revokedAt.source defaults to null');
    assert.strictEqual(user.consent.marketing.revokedAt.ip, null, 'marketing.revokedAt.ip defaults to null');
    assert.strictEqual(user.consent.marketing.revokedAt.text, null, 'marketing.revokedAt.text defaults to null');
  });

  test('consent-objects-always-present-even-on-empty-input', async () => {
    const user = createUser({});

    assert.ok(user.consent, 'consent object exists');
    assert.ok(user.consent.legal, 'consent.legal exists');
    assert.ok(user.consent.legal.grantedAt, 'consent.legal.grantedAt object exists (not null)');
    assert.ok(user.consent.marketing, 'consent.marketing exists');
    assert.ok(user.consent.marketing.grantedAt, 'consent.marketing.grantedAt object exists (not null)');
    assert.ok(user.consent.marketing.revokedAt, 'consent.marketing.revokedAt object exists (not null)');
  });

  test('consent-granted-marketing-preserves-fields', async () => {
    const user = createUser({
      consent: {
        legal: {
          status: 'granted',
          grantedAt: {
            timestamp: '2026-05-15T12:00:00.000Z',
            timestampUNIX: 1779235200,
            source: 'signup',
            ip: '1.2.3.4',
            text: 'I agree to the Terms of Service and Privacy Policy.',
          },
        },
        marketing: {
          status: 'granted',
          grantedAt: {
            timestamp: '2026-05-15T12:00:00.000Z',
            timestampUNIX: 1779235200,
            source: 'signup',
            ip: '1.2.3.4',
            text: 'Send me product updates and newsletters.',
          },
        },
      },
    });

    assert.strictEqual(user.consent.legal.status, 'granted', 'legal.status preserved');
    assert.strictEqual(user.consent.legal.grantedAt.timestamp, '2026-05-15T12:00:00.000Z', 'legal grantedAt.timestamp preserved');
    assert.strictEqual(user.consent.legal.grantedAt.timestampUNIX, 1779235200, 'legal grantedAt.timestampUNIX preserved');
    assert.strictEqual(user.consent.legal.grantedAt.source, 'signup', 'legal grantedAt.source preserved');
    assert.strictEqual(user.consent.legal.grantedAt.ip, '1.2.3.4', 'legal grantedAt.ip preserved');
    assert.strictEqual(user.consent.legal.grantedAt.text, 'I agree to the Terms of Service and Privacy Policy.', 'legal grantedAt.text preserved');

    assert.strictEqual(user.consent.marketing.status, 'granted', 'marketing.status preserved');
    assert.strictEqual(user.consent.marketing.grantedAt.source, 'signup', 'marketing grantedAt.source preserved');
    assert.strictEqual(user.consent.marketing.grantedAt.text, 'Send me product updates and newsletters.', 'marketing grantedAt.text preserved');

    // revokedAt still defaults to all nulls (not touched by input)
    assert.strictEqual(user.consent.marketing.revokedAt.timestamp, null, 'marketing revokedAt.timestamp defaults to null');
    assert.strictEqual(user.consent.marketing.revokedAt.source, null, 'marketing revokedAt.source defaults to null');
  });

  test('consent-marketing-declined-at-signup', async () => {
    const user = createUser({
      consent: {
        legal: {
          status: 'granted',
          grantedAt: {
            timestamp: '2026-05-15T12:00:00.000Z',
            timestampUNIX: 1779235200,
            source: 'signup',
            ip: '1.2.3.4',
            text: 'I agree to the Terms of Service and Privacy Policy.',
          },
        },
        marketing: {
          status: 'revoked',
          revokedAt: {
            timestamp: '2026-05-15T12:00:00.000Z',
            timestampUNIX: 1779235200,
            source: 'signup',
            ip: '1.2.3.4',
            text: null,
          },
        },
      },
    });

    assert.strictEqual(user.consent.legal.status, 'granted', 'legal.status granted');
    assert.strictEqual(user.consent.marketing.status, 'revoked', 'marketing.status revoked');
    assert.strictEqual(user.consent.marketing.grantedAt.timestamp, null, 'marketing grantedAt.timestamp is null (never granted)');
    assert.strictEqual(user.consent.marketing.grantedAt.source, null, 'marketing grantedAt.source is null');
    assert.strictEqual(user.consent.marketing.revokedAt.timestamp, '2026-05-15T12:00:00.000Z', 'marketing revokedAt.timestamp preserved');
    assert.strictEqual(user.consent.marketing.revokedAt.source, 'signup', 'marketing revokedAt.source preserved');
    assert.strictEqual(user.consent.marketing.revokedAt.ip, '1.2.3.4', 'marketing revokedAt.ip preserved');
    assert.strictEqual(user.consent.marketing.revokedAt.text, null, 'marketing revokedAt.text is null for decline');
  });

  test('consent-revoked-then-regranted-keeps-prior-revokedAt', async () => {
    const user = createUser({
      consent: {
        marketing: {
          status: 'granted',
          grantedAt: {
            timestamp: '2026-07-01T00:00:00.000Z',
            timestampUNIX: 1783785600,
            source: 'account-page',
            ip: '5.6.7.8',
            text: 'Send me product updates and newsletters.',
          },
          revokedAt: {
            timestamp: '2026-06-12T00:00:00.000Z',
            timestampUNIX: 1781251200,
            source: 'sendgrid-webhook',
            ip: null,
            text: null,
          },
        },
      },
    });

    assert.strictEqual(user.consent.marketing.status, 'granted', 'status is granted (latest action)');
    assert.strictEqual(user.consent.marketing.grantedAt.timestamp, '2026-07-01T00:00:00.000Z', 'grantedAt reflects most recent grant');
    assert.strictEqual(user.consent.marketing.grantedAt.source, 'account-page', 'grantedAt.source is account-page');
    // revokedAt still reflects the prior revoke (informational)
    assert.strictEqual(user.consent.marketing.revokedAt.timestamp, '2026-06-12T00:00:00.000Z', 'revokedAt preserves prior revoke');
    assert.strictEqual(user.consent.marketing.revokedAt.source, 'sendgrid-webhook', 'revokedAt.source preserves prior source');
  });

  test('consent-partial-input-fills-missing-leaves-with-null', async () => {
    const user = createUser({
      consent: {
        marketing: {
          status: 'granted',
          grantedAt: {
            timestamp: '2026-05-15T12:00:00.000Z',
            source: 'signup',
          },
        },
      },
    });

    assert.strictEqual(user.consent.marketing.status, 'granted', 'marketing.status preserved');
    assert.strictEqual(user.consent.marketing.grantedAt.timestamp, '2026-05-15T12:00:00.000Z', 'grantedAt.timestamp preserved');
    assert.strictEqual(user.consent.marketing.grantedAt.source, 'signup', 'grantedAt.source preserved');
    // Missing leaves default to null
    assert.strictEqual(user.consent.marketing.grantedAt.timestampUNIX, null, 'missing grantedAt.timestampUNIX defaults to null');
    assert.strictEqual(user.consent.marketing.grantedAt.ip, null, 'missing grantedAt.ip defaults to null');
    assert.strictEqual(user.consent.marketing.grantedAt.text, null, 'missing grantedAt.text defaults to null');
    // Legal not provided: gets full defaults
    assert.strictEqual(user.consent.legal.status, 'revoked', 'untouched legal defaults to revoked');
    assert.strictEqual(user.consent.legal.grantedAt.timestamp, null, 'untouched legal grantedAt.timestamp is null');
  });

  test('consent-round-trip-preserves-shape', async () => {
    const grantedDoc = {
      consent: {
        legal: {
          status: 'granted',
          grantedAt: {
            timestamp: '2026-05-15T12:00:00.000Z',
            timestampUNIX: 1779235200,
            source: 'signup',
            ip: '1.2.3.4',
            text: 'I agree to the Terms of Service.',
          },
        },
        marketing: {
          status: 'granted',
          grantedAt: {
            timestamp: '2026-05-15T12:00:00.000Z',
            timestampUNIX: 1779235200,
            source: 'signup',
            ip: '1.2.3.4',
            text: 'Send me updates.',
          },
          revokedAt: {
            timestamp: null,
            timestampUNIX: null,
            source: null,
            ip: null,
            text: null,
          },
        },
      },
    };

    // First pass: resolve from raw input
    const user1 = createUser(grantedDoc);

    // Second pass: resolve from the resolved doc (simulates Firestore read-back)
    const user2 = createUser(user1);

    assert.deepStrictEqual(user1.consent, user2.consent, 'consent round-trips identically');
  });

  // ─── Unique/generated values ───
  test('api-keys-are-unique-per-call', async () => {
    const u1 = createUser({});
    const u2 = createUser({});

    // privateKey uses UIDGenerator which should produce unique values
    assert.notStrictEqual(u1.api.privateKey, u2.api.privateKey, 'privateKey should be unique per call');
    assert.notStrictEqual(u1.api.clientId, u2.api.clientId, 'clientId should be unique per call');
  });

  test('existing-api-keys-not-overwritten', async () => {
    const user = createUser({
      api: { clientId: 'my-client-id', privateKey: 'my-secret-key' },
    });

    assert.strictEqual(user.api.clientId, 'my-client-id', 'existing clientId preserved');
    assert.strictEqual(user.api.privateKey, 'my-secret-key', 'existing privateKey preserved');
  });

  // ─── Complex real-world user ───
  test('full-real-world-user-preserves-everything', async () => {
    const user = createUser({
      auth: { uid: 'V4U9wR0AiLUQRxpcP7WhgA4FX9H2', email: 'ian@example.com', temporary: false },
      subscription: {
        product: { id: 'premium', name: 'Premium' },
        status: 'active',
        expires: { timestamp: '2026-12-31T00:00:00.000Z', timestampUNIX: 1798761600 },
        trial: { claimed: true, expires: { timestamp: '2024-01-01T00:00:00.000Z', timestampUNIX: 1704067200 } },
        payment: { provider: 'stripe', resourceId: 'sub_abc', frequency: 'annually' },
      },
      roles: { admin: true, betaTester: true, developer: true, superAdmin: true },
      flags: { signupProcessed: true, onboarded: true },
      affiliate: { code: 'IAN7', referrals: ['ref1', 'ref2'] },
      api: { clientId: 'uuid-123', privateKey: 'key-456' },
      connections: {
        google: {
          'google-sub-ian': {
            token: { access_token: 'ya29.real', refresh_token: '1//real', expiry_date: 1700000000 },
            identity: { id: 'google-sub-ian', email: 'ian@gmail.com', name: 'Ian W', picture: 'https://photo.url' },
          },
        },
      },
      usage: {
        requests: { monthly: 100, total: 5000, last: { id: 'req-z', timestamp: '2025-12-01T00:00:00.000Z', timestampUNIX: 1764633600 } },
        emails: { monthly: 42, total: 2100, last: { id: 'em-z', timestamp: '2025-12-01T00:00:00.000Z', timestampUNIX: 1764633600 } },
      },
      personal: {
        name: { first: 'Ian', last: 'Wiedenman' },
        company: { name: 'ITW Creative Works', position: 'CEO' },
        birthday: { timestamp: '1990-05-15T00:00:00.000Z', timestampUNIX: 642988800 },
      },
      attribution: {
        affiliate: { code: 'PARTNER1', timestamp: '2024-06-01T00:00:00.000Z' },
        last: { tags: { utm_source: 'twitter', utm_campaign: 'launch' }, url: 'https://example.com' },
      },
    });

    // Everything should be preserved exactly
    assert.strictEqual(user.auth.uid, 'V4U9wR0AiLUQRxpcP7WhgA4FX9H2', 'uid preserved');
    assert.strictEqual(user.subscription.product.id, 'premium', 'product preserved');
    assert.strictEqual(user.roles.superAdmin, true, 'custom role preserved');
    assert.strictEqual(user.flags.onboarded, true, 'custom flag preserved');
    assert.strictEqual(user.affiliate.code, 'IAN7', 'affiliate code preserved');
    assert.deepStrictEqual(user.affiliate.referrals, ['ref1', 'ref2'], 'referrals preserved');
    assert.strictEqual(user.api.clientId, 'uuid-123', 'api clientId preserved');
    assert.strictEqual(user.connections.google['google-sub-ian'].token.access_token, 'ya29.real', 'connections token preserved');
    assert.strictEqual(user.connections.google['google-sub-ian'].identity.email, 'ian@gmail.com', 'connections identity preserved');
    assert.strictEqual(user.usage.emails.monthly, 42, 'usage emails preserved');
    assert.strictEqual(user.personal.name.first, 'Ian', 'name preserved');
    assert.strictEqual(user.personal.company.name, 'ITW Creative Works', 'company preserved');
    assert.strictEqual(user.personal.birthday.timestampUNIX, 642988800, 'birthday preserved');
    assert.strictEqual(user.attribution.last.tags.utm_source, 'twitter', 'utm tags preserved');
  });
});
