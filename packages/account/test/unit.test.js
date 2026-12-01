/**
 * Unit tests for @omega.js/account — engine semantics, generator injection,
 * the frontend auth-user overlay, and resolveSubscription derivations.
 * (Byte-parity with @omega.js/backend's live user.js is covered by golden-master.test.js.)
 */
const fs = require('fs');
const path = require('path');
const { describe, test, expect } = require('@omega.js/devkit/test');

const { USER_SCHEMA, User, resolveAccount, resolveSubscription } = require('../src/index.js');

// The framework half of the Firestore rules, whose user rule denies client writes
// to the keys its isWritingFrameworkField() list names
const FRAMEWORK_RULES = path.join(__dirname, '..', '..', 'backend', 'templates', 'firestore.framework.rules');

describe('unit', () => {
  // ─── Defaults & generators ───
  test('empty input resolves full defaults; generated fields are null without generators', () => {
    const account = resolveAccount({});

    expect(account.auth.uid).toBe(null);
    expect(account.subscription.product.id).toBe('basic');
    expect(account.subscription.status).toBe('active');
    expect(account.subscription.expires.timestamp).toBe('1970-01-01T00:00:00.000Z');
    expect(account.subscription.expires.timestampUNIX).toBe(0);
    expect(account.flags.signupProcessed).toBe(false);
    expect(account.consent.legal.status).toBe('revoked');

    // No generators injected → null (frontend mode: real values come from the backend)
    expect(account.api.clientId).toBe(null);
    expect(account.api.privateKey).toBe(null);
    expect(account.affiliate.code).toBe(null);
  });

  test('#663: personal.location carries postalCode and street, null until filled', () => {
    const empty = resolveAccount({});

    expect(empty.personal.location.postalCode).toBe(null);
    expect(empty.personal.location.street).toBe(null);

    const filled = resolveAccount({ personal: { location: { postalCode: '90210', street: '123 Main Street' } } });

    expect(filled.personal.location.postalCode).toBe('90210');
    expect(filled.personal.location.street).toBe('123 Main Street');
  });

  test('injected generators feed $uuid/$randomId/$apiKey', () => {
    const account = resolveAccount({}, {
      generators: { uuid: () => 'u-1', randomId: () => 'r-1', apiKey: () => 'k-1' },
    });

    expect(account.api.clientId).toBe('u-1');
    expect(account.api.privateKey).toBe('k-1');
    expect(account.affiliate.code).toBe('r-1');
  });

  test('metadata.created/updated default to now (ISO + unix pair)', () => {
    const before = Math.floor(Date.now() / 1000);
    const account = resolveAccount({});
    const after = Math.floor(Date.now() / 1000);

    expect(account.metadata.created.timestampUNIX >= before && account.metadata.created.timestampUNIX <= after).toBeTruthy();
    expect(Math.floor(new Date(account.metadata.created.timestamp).getTime() / 1000)).toBe(account.metadata.created.timestampUNIX);
  });

  test('array defaults are fresh copies (no shared references)', () => {
    const first = resolveAccount({});
    first.affiliate.referrals.push('mutated');

    expect(resolveAccount({}).affiliate.referrals).toStrictEqual([]);
  });

  // ─── Type handling ───
  test('coercion: strings/numbers/booleans converge to schema types', () => {
    const account = resolveAccount({
      auth: { uid: 12345, temporary: 'true' },
      subscription: { payment: { price: '4.99' }, trial: { claimed: 1 } },
      personal: { telephone: { countryCode: '49', national: 'not-a-number' } },
    });

    expect(account.auth.uid).toBe('12345');
    expect(account.auth.temporary).toBe(true);
    expect(account.subscription.payment.price).toBe(4.99);
    expect(account.subscription.trial.claimed).toBe(true);
    expect(account.personal.telephone.countryCode).toBe(49);
    expect(account.personal.telephone.national).toBe(0); // NaN → default
  });

  test('nullable semantics: null survives on nullable fields, resets non-nullable ones', () => {
    const account = resolveAccount({
      personal: { gender: null },
      subscription: { product: { id: null }, payment: { price: null } },
    });

    expect(account.personal.gender).toBe(null);
    expect(account.subscription.product.id).toBe('basic');
    expect(account.subscription.payment.price).toBe(0);
  });

  test('array type: non-array input falls back to default', () => {
    const account = resolveAccount({ affiliate: { referrals: 'not-an-array' } });

    expect(account.affiliate.referrals).toStrictEqual([]);
  });

  // ─── Passthrough & template ───
  test('$passthrough keeps unknown keys, the root included; plain branches strip them', () => {
    const account = resolveAccount({
      roles: { admin: true, customRole: true },
      connections: { google: { 'google-sub-1': { token: 'tok' } } },
      unknownTopLevel: { kept: true },
      auth: { unknownNested: { stripped: true } },
    });

    expect(account.roles.customRole).toBe(true);
    expect(account.connections).toStrictEqual({ google: { 'google-sub-1': { token: 'tok' } } });
    expect(account.unknownTopLevel).toStrictEqual({ kept: true });
    expect('unknownNested' in account.auth).toBe(false);
  });

  test('a brand\'s own top-level key rides through resolveAccount and User, framework keys still defaulted', () => {
    const account = resolveAccount({ notes: { created: 3 } });

    expect(account.notes.created).toBe(3);
    expect(account.subscription.product.id).toBe('basic');
    expect(account.auth.uid).toBe(null);
    expect(account.flags.signupProcessed).toBe(false);

    const stored = new User({ notes: { created: 3 } }).toJSON();

    expect(stored.notes.created).toBe(3);
    expect(stored.subscription.product.id).toBe('basic');
    expect(stored.consent.legal.status).toBe('revoked');
  });

  test('a brand key cannot shadow one of User\'s derived getters: new User throws naming it', () => {
    expect(() => new User({ plan: {} })).toThrow(Error);
    expect(() => new User({ plan: {} })).toThrow(/plan/);
  });

  test('the framework rules deny client writes to every key the User guard blocks', () => {
    const rules = fs.readFileSync(FRAMEWORK_RULES, 'utf8');
    const list = rules.match(/function isWritingFrameworkField\(\)\s*\{\s*return isWritingAny\(\[([^\]]*)\]\)/);

    expect(list, 'isWritingFrameworkField() is no longer one isWritingAny([...]) list').toBeTruthy();

    const denied = [...list[1].matchAll(/'([^']+)'/g)].map((match) => match[1]);
    const guarded = [...Object.getOwnPropertyNames(User.prototype).filter((name) => name !== 'constructor'), 'profile'];
    const open = guarded.filter((name) => !denied.includes(name));

    expect(open, 'a client could write a key new User() refuses to build from').toStrictEqual([]);
  });

  test('$template resolves dynamic usage keys against the template shape', () => {
    const account = resolveAccount({
      usage: { requests: { monthly: '5', last: { timestampUNIX: 1788397430 } } },
    });

    expect(account.usage.requests.monthly).toBe(5);
    expect(account.usage.requests.daily).toBe(0);
    expect(account.usage.requests.total).toBe(0);
    expect(account.usage.requests.last.timestampUNIX).toBe(1788397430);
    expect(account.usage.requests.last.timestamp).toBe('1970-01-01T00:00:00.000Z');
  });

  test('#647: usage.last carries only WHEN the counter moved — the retired `id` is gone', () => {
    const account = resolveAccount({ usage: { requests: { monthly: 1 } } });

    expect(Object.keys(account.usage.requests.last), 'a schema field nothing writes reads as a fact that is always null').toStrictEqual(['timestamp', 'timestampUNIX']);
  });

  // ─── Auth-user overlay (frontend semantic) ───
  test('options.user fills missing auth identity but never overrides the doc', () => {
    const fresh = resolveAccount({}, { user: { uid: 'fb-1', email: 'fb@example.com' } });
    expect(fresh.auth.uid).toBe('fb-1');
    expect(fresh.auth.email).toBe('fb@example.com');

    const existing = resolveAccount(
      { auth: { uid: 'doc-1', email: 'doc@example.com' } },
      { user: { uid: 'fb-1', email: 'fb@example.com' } },
    );
    expect(existing.auth.uid).toBe('doc-1');
    expect(existing.auth.email).toBe('doc@example.com');
  });

  // ─── The applied discount ───
  test('an applied winback discount survives resolution, source and all', () => {
    // The card that renders it reads the RESOLVED account, and resolution strips
    // every key the schema does not name — so a claim the route persisted has to
    // come back out of the engine intact ([#325]).
    const account = resolveAccount({
      subscription: {
        product: { id: 'premium' },
        status: 'active',
        discount: {
          valid: true,
          code: 'WINBACK50',
          percent: 50,
          amount: 0,
          duration: 'once',
          source: 'winback',
          resourceId: 'sub_live',
        },
      },
    });

    expect(account.subscription.discount).toStrictEqual({
      valid: true,
      code: 'WINBACK50',
      percent: 50,
      amount: 0,
      duration: 'once',
      source: 'winback',
      resourceId: 'sub_live',
    });
  });

  test('the discount names the subscription it was applied to', () => {
    // The stamp is what makes the node clearable ([#333]): the webhook pipeline
    // compares it against the subscription the event is about, and a mismatch is a
    // NEW subscription that never claimed this discount. Resolution strips every
    // key the schema does not name, so a stamp the engine drops is a discount that
    // rides a resubscribe forever and silently retires the save offer.
    const account = resolveAccount({
      subscription: {
        discount: { valid: true, code: 'WINBACK50', percent: 50, duration: 'once', source: 'winback', resourceId: 'sub_old' },
      },
    });

    expect(account.subscription.discount.resourceId).toBe('sub_old');
  });

  test('a fresh account carries no discount at all', () => {
    const discount = resolveAccount({}).subscription.discount;

    expect(discount.valid, 'absent and denied are the same thing to a reader').toBe(false);
    expect(discount.code).toBe(null);
    expect(discount.source, 'and nothing claims to be a winback claim').toBe(null);
    expect(discount.resourceId, 'and none names a subscription').toBe(null);
  });

  test('a checkout discount keeps its OWN source — the winback claim is not the shape', () => {
    // A code typed at checkout sets this same node, and a winback pitch suppressed
    // by someone else's promo is an offer silently withheld. `source` is what the
    // pitch gate reads, so the two are never the same signal.
    const account = resolveAccount({
      subscription: {
        discount: { valid: true, code: 'WELCOME10OFF', amount: 10, duration: 'once', source: 'checkout' },
      },
    });

    expect(account.subscription.discount.source).toBe('checkout');
    expect(account.subscription.discount.amount).toBe(10);
    expect(account.subscription.discount.percent, 'the shape it is not reports zero, never undefined').toBe(0);
  });

  // ─── resolveSubscription ───
  test('fresh account resolves to basic/inactive/never-paid', () => {
    expect(resolveSubscription(resolveAccount({}))).toStrictEqual({
      plan: 'basic',
      active: false,
      trialing: false,
      cancelling: false,
      everPaid: false,
    });
  });

  test('active paid plan resolves plan/active/everPaid', () => {
    const account = resolveAccount({
      subscription: {
        product: { id: 'premium' },
        status: 'active',
        payment: { startDate: { timestampUNIX: 1735689600 } },
      },
    });

    expect(resolveSubscription(account)).toStrictEqual({
      plan: 'premium',
      active: true,
      trialing: false,
      cancelling: false,
      everPaid: true,
    });
  });

  test('unexpired claimed trial is trialing; cancellation only counts when not trialing', () => {
    const future = Math.floor(Date.now() / 1000) + 86400;

    const trialing = resolveAccount({
      subscription: {
        product: { id: 'premium' },
        status: 'active',
        trial: { claimed: true, expires: { timestampUNIX: future } },
        cancellation: { pending: true },
      },
    });
    expect(resolveSubscription(trialing)).toStrictEqual({
      plan: 'premium',
      active: true,
      trialing: true,
      cancelling: false,
      everPaid: false,
    });

    const cancelling = resolveAccount({
      subscription: {
        product: { id: 'premium' },
        status: 'active',
        cancellation: { pending: true },
      },
    });
    expect(resolveSubscription(cancelling)).toStrictEqual({
      plan: 'premium',
      active: true,
      trialing: false,
      cancelling: true,
      everPaid: false,
    });
  });

  test('suspended paid plan falls back to basic', () => {
    const account = resolveAccount({
      subscription: { product: { id: 'premium' }, status: 'suspended' },
    });

    expect(resolveSubscription(account)).toStrictEqual({
      plan: 'basic',
      active: false,
      trialing: false,
      cancelling: false,
      everPaid: false,
    });
  });

  // ─── Schema export sanity ───
  test('USER_SCHEMA is exported and carries the canonical branches', () => {
    for (const branch of ['auth', 'subscription', 'roles', 'flags', 'affiliate', 'metadata', 'activity', 'api', 'usage', 'personal', 'connections', 'attribution', 'trackingConsent', 'consent']) {
      expect(USER_SCHEMA[branch], `missing branch: ${branch}`).toBeTruthy();
    }
  });
});
