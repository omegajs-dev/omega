const { TEST_ACCOUNTS, getAccountDefinitions, getFirstPaidProduct, buildOrderFixture, buildSessionFixtures } = require('../../dist/test/test-accounts.js');
const isTrialing = require('../../dist/omega/routes/payments/cancel/_is-trialing.js');
const assert = require('node:assert/strict');
const { describe, test, emulator } = require('@omega.js/backend/test');

/**
 * Test: the seeded personas' billing data ([#263](https://github.com/Omega-JS-Stack/omega/issues/263))
 *
 * A persona that HOLDS a paid plan is a persona that BOUGHT one, and a purchase
 * leaves three marks: a price and a cadence the brand actually sells, a term that
 * ends when the billing cycle does, and an order record behind it. A hollow seed
 * (no price, no cadence, an expiry a decade out, an orderId naming a document that
 * was never written) renders as an empty billing panel and answers a cancel with a
 * plan nobody sells.
 *
 * And every persona is a FULL account ([#327](https://github.com/Omega-JS-Stack/omega/issues/327)),
 * journey ones included: identical in shape AND in substance to a real user, so QA
 * signed in as one sees exactly what a customer sees. The completeness cases below
 * are what stops a persona added tomorrow from arriving half-built — the referrals
 * and the active sessions an established account carries included
 * ([#343](https://github.com/Omega-JS-Stack/omega/issues/343)), because those two
 * lists were the last ones a persona could not fill.
 *
 * PURE: reads the seeder's own definitions against the brand catalog — no emulator,
 * no Firestore. What it pins is the SEED, which is what every payment suite and the
 * dev palette start from.
 */
describe('Seeded personas carry legitimate billing data', () => {
  // A persona holding a paid plan (or carrying a purchase record for one it
  // has since lapsed from) quotes the catalog's own price and cadence.
  test('purchased-personas-quote-the-catalog', async (t) => {
    const { config } = await emulator();
    if (!paidPlan(config)) {
      return t.skip('No paid subscription product configured in this brand');
    }

    const definitions = getAccountDefinitions('example.com', config);
    const purchased = Object.entries(definitions).filter(([, definition]) => isPurchase(definition.properties?.subscription));

    assert.ok(purchased.length > 0, 'The seeder must define personas that bought a subscription');

    for (const [key, definition] of purchased) {
      const subscription = definition.properties.subscription;
      const payment = subscription.payment || {};
      const plan = planBought(subscription, config);

      assert.ok(plan, `Persona '${key}' names a plan the catalog does not carry`);
      assert.ok(payment.frequency && plan.prices[payment.frequency] !== undefined, `Persona '${key}' must be billed at a cadence the catalog sells ${plan.id} at (got ${payment.frequency})`);
      assert.strictEqual(payment.price, plan.prices[payment.frequency], `Persona '${key}' must quote the catalog price for ${plan.id}/${payment.frequency}`);
      assert.ok(payment.price > 0, `Persona '${key}' bought a paid plan, so its price cannot be 0`);
    }
  });

  // A live term runs to the end of the cycle it is being billed on, not to a
  // date a decade away no real provider would ever record.
  test('live-terms-end-with-the-billing-cycle', async () => {
    const { config } = await emulator();
    const definitions = getAccountDefinitions('example.com', config);
    const nowUNIX = Math.floor(Date.now() / 1000);

    for (const [key, definition] of Object.entries(definitions)) {
      const subscription = definition.properties?.subscription;
      const expiresUNIX = subscription?.expires?.timestampUNIX;

      // Lapsed and never-subscribed personas are out: a past expiry (or none
      // at all) is exactly what they are seeded to represent.
      if (!expiresUNIX || expiresUNIX <= nowUNIX) {
        continue;
      }

      const cadence = subscription.payment?.frequency || 'monthly';
      const cycleDays = { daily: 1, weekly: 7, monthly: 30, annually: 365 }[cadence];
      const remaining = (expiresUNIX - nowUNIX) / 86400;

      assert.ok(cycleDays, `Persona '${key}' is billed at an unknown cadence (${cadence})`);
      assert.ok(remaining <= cycleDays + 1, `Persona '${key}' expires ${Math.round(remaining)} days out: a ${cadence} term ends within ${cycleDays}`);
    }
  });

  // The orderId on a seeded subscription names a purchase record the backend
  // reads back (the test cancel provider's plan lookup, the test webhook
  // library's resource rebuild, the per-owner trial-eligibility query). Every
  // one of them must have a fixture behind it.
  test('every-seeded-orderid-has-an-order-fixture', async (t) => {
    const { config } = await emulator();
    if (!paidPlan(config)) {
      return t.skip('No paid subscription product configured in this brand');
    }

    const paidProduct = getFirstPaidProduct(config);
    const definitions = getAccountDefinitions('example.com', config);
    const seeded = Object.entries(TEST_ACCOUNTS).filter(([, account]) => account.properties?.subscription?.payment?.orderId);

    assert.ok(seeded.length > 0, 'The seeder must define personas whose subscription names an order');

    for (const [key, account] of seeded) {
      const orderId = account.properties.subscription.payment.orderId;
      const held = definitions[key].properties.subscription.product;
      // The plan the order records is the persona's own: the catalog's first
      // paid plan only stands in for one that lapsed back to basic.
      const bought = held.id !== 'basic' ? held.id : paidProduct.id;
      const fixture = buildOrderFixture(key, config);

      assert.ok(fixture, `Persona '${key}' names order ${orderId} but the seeder builds no fixture for it`);
      assert.strictEqual(fixture.orderId, orderId, `The fixture for '${key}' must be the order its subscription names`);
      assert.strictEqual(fixture.doc.id, orderId, 'The order document is keyed by its own id');
      assert.strictEqual(fixture.doc.owner, account.uid, `The order for '${key}' belongs to that persona`);
      assert.strictEqual(fixture.doc.type, 'subscription', `The order for '${key}' records a subscription purchase`);
      assert.strictEqual(fixture.doc.productId, bought, `The order for '${key}' names the plan that was bought`);
      assert.strictEqual(fixture.doc.unified.product.id, bought, `The order's unified product for '${key}' is the plan that was bought`);
      assert.strictEqual(fixture.doc.unified.status, account.properties.subscription.status, `The order for '${key}' mirrors the subscription's state`);
      assert.ok(fixture.doc.unified.payment.price > 0, `The order for '${key}' records what was paid`);
      assert.ok(fixture.doc.unified.payment.frequency, `The order for '${key}' records the cadence it was bought on`);

      // The blocks a real order carries: the cancel/refund requests the routes
      // write onto it, and the stamps of what last touched it.
      assert.strictEqual(fixture.doc.requests.cancellation, null, `Nothing has requested a cancellation of '${key}' order`);
      assert.strictEqual(fixture.doc.requests.refund, null, `Nothing has requested a refund of '${key}' order`);
      assert.ok(fixture.doc.metadata.created.timestampUNIX > 0, `The order for '${key}' records when it was created`);
      assert.ok(fixture.doc.metadata.updated.timestampUNIX > 0, `The order for '${key}' records when it was last written`);
      assert.strictEqual(fixture.doc.metadata.updatedBy.event.name, 'seed', `The order for '${key}' names the seed as its writer, not a webhook`);
    }
  });

  // A project's own personas (`test/_init.js` accounts) are seeded by the same
  // seeder, so a purchase in a project persona's name is as real as a
  // framework one's, and the order names the plan THAT persona holds.
  test('project-personas-get-their-own-order-fixtures', async (t) => {
    const { config } = await emulator();
    const plan = otherPaidPlan(config) || paidPlan(config);

    if (!plan) {
      return t.skip('No paid subscription product configured in this brand');
    }

    const extraAccounts = {
      'project-subscriber': {
        id: 'project-subscriber',
        uid: '_test-project-subscriber',
        email: '_test.project-subscriber@{domain}',
        properties: {
          roles: {},
          subscription: {
            product: { id: plan.id, name: plan.name },
            status: 'active',
            payment: { provider: 'test', resourceId: 'sub_test_project', orderId: '_test-order-project-subscriber' },
          },
        },
      },
    };

    const fixture = buildOrderFixture('project-subscriber', config, extraAccounts);

    assert.ok(fixture, 'A project persona naming an order must get a fixture, not a dangling id');
    assert.strictEqual(fixture.orderId, '_test-order-project-subscriber', 'The fixture is the order the project persona names');
    assert.strictEqual(fixture.doc.owner, '_test-project-subscriber', 'The order belongs to the project persona');
    assert.strictEqual(fixture.doc.productId, plan.id, 'The order names the plan the persona actually holds, not the catalog default');
    assert.strictEqual(fixture.doc.unified.payment.price, plan.prices[Object.keys(plan.prices)[0]], 'The order records the catalog price of that plan');
  });

  // A plan the catalog does not sell has no price to quote, so the seeder
  // quotes none: a persona on one keeps its seed exactly as written rather
  // than gaining null billing data that reads like an answer.
  test('unpriced-plans-invent-no-billing-data', async () => {
    const { config } = await emulator();
    const extraAccounts = {
      'project-unpriced': {
        id: 'project-unpriced',
        uid: '_test-project-unpriced',
        email: '_test.project-unpriced@{domain}',
        properties: {
          roles: {},
          subscription: {
            product: { id: '_test-unsold-plan', name: 'Unsold' },
            status: 'active',
            payment: { provider: 'test', resourceId: 'sub_test_unpriced' },
          },
        },
      },
    };

    const definition = getAccountDefinitions('example.com', config, extraAccounts)['project-unpriced'];
    const payment = definition.properties.subscription.payment;

    assert.strictEqual(payment.provider, 'test', 'The seeded payment record is left as written');
    assert.strictEqual(payment.frequency, undefined, 'A plan with no catalog price gets no cadence written onto it');
    assert.strictEqual(payment.price, undefined, 'A plan with no catalog price gets no price written onto it');
  });

  // The counterpart guard: a persona that never bought anything must stay
  // pristine. `journey-flows-trial` in particular: any subscription order in
  // its name disqualifies it from the trial its journey exists to prove.
  test('never-subscribed-personas-stay-hollow', async () => {
    const { config } = await emulator();
    const definitions = getAccountDefinitions('example.com', config);

    for (const key of ['basic', 'journey-flows-trial', 'consent-granted']) {
      const subscription = definitions[key].properties.subscription;

      assert.strictEqual(subscription.product.id, 'basic', `Persona '${key}' is a free account`);
      assert.strictEqual(subscription.payment, undefined, `Persona '${key}' never bought anything, so it carries no payment record`);
      assert.strictEqual(buildOrderFixture(key, config), null, `Persona '${key}' must have no order behind it`);
    }
  });

  // The suite-exclusive purchasers: each discount case BUYS a subscription, so
  // each gets its own account, and each must ARRIVE owning nothing. Checkout
  // refuses a caller holding a paid plan, and the trial cases read eligibility
  // off a per-owner order query any seeded purchase would answer.
  test('the-discount-suites-purchasers-arrive-owning-nothing', async () => {
    const { config } = await emulator();
    const definitions = getAccountDefinitions('example.com', config);
    const purchasers = Object.keys(TEST_ACCOUNTS).filter((key) => key.startsWith('intent-discount-'));

    assert.ok(purchasers.length > 0, 'The seeder must declare the discount suites their own purchasers');

    for (const key of purchasers) {
      const subscription = definitions[key].properties.subscription;

      assert.strictEqual(subscription.product.id, 'basic', `Persona '${key}' must arrive on the free tier`);
      assert.strictEqual(subscription.payment, undefined, `Persona '${key}' has bought nothing yet, so it carries no payment record`);
      assert.strictEqual(buildOrderFixture(key, config), null, `Persona '${key}' must have no order behind it`);
    }
  });

  // The steady-state mid-trial persona: a subscriber inside the catalog's
  // trial, which only reads as one if its term ends exactly when the trial
  // does, the equality routes/payments/cancel/_is-trialing.js tells a running
  // trial from a converted one by.
  test('the-trialing-persona-is-inside-its-trial', async (t) => {
    const { config } = await emulator();
    if (!paidPlan(config)) {
      return t.skip('No paid subscription product configured in this brand');
    }

    const plan = getFirstPaidProduct(config);
    const definition = getAccountDefinitions('example.com', config)['premium-trialing'];

    assert.ok(definition, 'The seeder must define a mid-trial persona');

    const subscription = definition.properties.subscription;

    assert.strictEqual(subscription.product.id, plan.id, 'The trialing persona holds the catalog\'s paid plan');
    assert.strictEqual(subscription.status, 'active', 'A live trial IS an active subscription: the providers\' trialing status maps to active');
    assert.strictEqual(subscription.trial.claimed, true, 'The trial has been claimed');
    assert.strictEqual(subscription.trial.outcome, null, 'A trial that is still running has not ended in anything yet');
    assert.strictEqual(subscription.expires.timestampUNIX, subscription.trial.expires.timestampUNIX, 'The term ends exactly when the trial does: the equality that makes it read as trialing');
    assert.ok(isTrialing(subscription), 'The cancel flow must read this persona as trialing');

    // The trial runs for as long as the BRAND offers it on that plan, not a
    // hand-typed length the catalog never promised.
    const catalogDays = (config.payment?.products || []).find((product) => product.id === plan.id)?.trial?.days || 14;
    const remaining = (subscription.trial.expires.timestampUNIX - Math.floor(Date.now() / 1000)) / 86400;

    assert.ok(Math.abs(remaining - catalogDays) < 1, `The trial must run the catalog's ${catalogDays} days (got ${Math.round(remaining)})`);

    // And the purchase record behind it carries the same trial (the order's
    // `unified` IS the subscription).
    const fixture = buildOrderFixture('premium-trialing', config);

    assert.ok(fixture, 'The trialing persona names an order, so it must have one');
    assert.strictEqual(fixture.doc.unified.trial.claimed, true, 'The purchase record shows the subscription was bought on a trial');
    assert.strictEqual(fixture.doc.unified.expires.timestampUNIX, subscription.expires.timestampUNIX, 'The order records the same term the persona holds');
  });

  // Every persona is a FULL account: account creation writes the schema's
  // SHAPE and nothing else, so a persona that stopped there is a nameless
  // account from nowhere on every surface that shows a person. This guards
  // every persona added later.
  test('every-persona-is-a-full-account', async () => {
    const { config } = await emulator();
    const definitions = getAccountDefinitions('example.com', config);

    for (const [key, definition] of Object.entries(definitions)) {
      const { personal, activity } = definition.properties;

      for (const path of REAL_ACCOUNT_LEAVES) {
        const value = leafAt({ personal, activity }, path);

        assert.ok(value !== undefined && value !== null && value !== '', `Persona '${key}' must carry ${path}: a real user has one`);
      }

      // The numeric leaves default to 0, which is the schema saying "unset".
      assert.ok(personal.telephone.national > 0, `Persona '${key}' must carry a telephone number`);
      assert.ok(personal.birthday.timestampUNIX > 0, `Persona '${key}' must carry a birthday`);
      assert.notStrictEqual(activity.geolocation.latitude, 0, `Persona '${key}' must be somewhere (latitude)`);
      assert.notStrictEqual(activity.geolocation.longitude, 0, `Persona '${key}' must be somewhere (longitude)`);
      assert.strictEqual(typeof activity.client.mobile, 'boolean', `Persona '${key}' signed up on a known form factor`);

      // The location is ONE fact: where the request came from is where the
      // person says they are. A persona split across two places is a bug in
      // the seeder, and it renders as one on the account page.
      assert.strictEqual(personal.location.country, activity.geolocation.country, `Persona '${key}' lives where it signed up from (country)`);
      assert.strictEqual(personal.location.city, activity.geolocation.city, `Persona '${key}' lives where it signed up from (city)`);
    }
  });

  // The dev palette's roster. The `palette` label makes the SEED the one
  // owner, never a hand-curated copy: a labeled persona is human-facing, and
  // what routes/test/roster hands the palette is exactly the list below, in
  // exactly this order.
  test('the-palette-roster-is-the-seeds-own', async () => {
    const { config } = await emulator();
    const labelled = Object.entries(TEST_ACCOUNTS).filter(([, account]) => account.palette);

    assert.deepStrictEqual(labelled.map(([, account]) => [account.email.split('@')[0], account.palette]), [
      ['_test.admin', 'Admin'],
      ['_test.basic', 'Basic'],
      ['_test.premium-active', 'Premium'],
      ['_test.premium-trialing', 'Trialing'],
      ['_test.premium-expired', 'Expired'],
      ['_test.premium-suspended', 'Suspended'],
      ['_test.premium-cancelling', 'Cancelling'],
      ['_test.refunded', 'Refunded'],
      ['_test.usage-spread', 'Usage'],
      ['_test.referrer', 'Referrer'],
      ['_test.referred', 'Referred'],
      ['_test.journey-flows-upgrade', 'Journey: Upgrade'],
      ['_test.journey-flows-cancel', 'Journey: Cancel'],
      ['_test.journey-flows-failure', 'Journey: Failure'],
      ['_test.journey-flows-trial', 'Journey: Trial'],
    ], 'The palette-facing personas are these, in the order the seeder declares them');

    // The machinery an automated suite drives is never offered to somebody
    // mid-suite: a deletion fixture, a signup the suite has to perform
    // itself, a consent state a lifecycle test establishes, and the
    // suite-exclusive purchasers.
    for (const key of [
      'delete', 'delete-by-admin', 'signup-merge', 'consent-granted',
      'journey-payments-winback', 'journey-payments-winback-decline',
      'journey-payments-plan-switch', 'journey-payments-plan-switch-trial',
      'journey-payments-uncancel',
      'webhook-chargebee-unreachable', 'webhook-retry-sweep',
      'intent-discount-percent-url', 'intent-discount-amount-trial',
    ]) {
      assert.strictEqual(TEST_ACCOUNTS[key].palette, undefined, `Persona '${key}' is machinery, so the palette must not offer it`);
    }

    // A persona a human signs in as is a persona a human LOOKS at, so every
    // labeled one is a full account: the same leaves the sweep
    // above requires of the whole table, asserted here as the roster's own
    // entry requirement.
    const definitions = getAccountDefinitions('example.com', config);

    for (const [key] of labelled) {
      const definition = definitions[key];

      assert.ok(definition, `Palette persona '${key}' must be a seeded account`);

      for (const path of REAL_ACCOUNT_LEAVES) {
        const value = leafAt(definition.properties, path);

        assert.ok(value !== undefined && value !== null && value !== '', `Palette persona '${key}' must carry ${path}: QA signs in as it and sees exactly that`);
      }
    }
  });

  // The profile is DERIVED from the persona key, never rolled, so the account
  // QA screenshotted last week is the account in front of them today, and a
  // reseed never shuffles who anybody is.
  test('a-persona-profile-is-the-same-on-every-boot', async () => {
    const { config } = await emulator();
    const first = getAccountDefinitions('example.com', config);
    const second = getAccountDefinitions('example.com', config);

    for (const key of Object.keys(first)) {
      assert.deepStrictEqual(second[key].properties.personal, first[key].properties.personal, `Persona '${key}' must draw the same identity on every seed`);
      assert.deepStrictEqual(second[key].properties.activity, first[key].properties.activity, `Persona '${key}' must draw the same signup context on every seed`);
    }
  });

  // A persona bought through the TEST provider carries what that provider
  // writes. The negative-path fixtures are excluded by construction, not by an
  // exemption list: they name a null or unknown provider, which is the whole
  // point of them.
  test('test-provider-personas-carry-the-record-it-writes', async (t) => {
    const { config } = await emulator();
    if (!paidPlan(config)) {
      return t.skip('No paid subscription product configured in this brand');
    }

    const definitions = getAccountDefinitions('example.com', config);
    const bought = Object.entries(definitions).filter(([, definition]) => definition.properties.subscription?.payment?.provider === 'test');

    assert.ok(bought.length > 0, 'The seeder must define personas bought through the test provider');

    for (const [key, definition] of bought) {
      const payment = definition.properties.subscription.payment;

      assert.ok(payment.resourceId, `Persona '${key}' must name the resource the provider holds its subscription under`);
      assert.ok(payment.startDate?.timestampUNIX > 0, `Persona '${key}' must record when its subscription began`);
      assert.ok(payment.updatedBy?.event?.name, `Persona '${key}' must name the event that last wrote its subscription`);
      assert.ok(payment.updatedBy?.date?.timestampUNIX > 0, `Persona '${key}' must record when that event landed`);

      // The write's DATE follows the term: a term that already ended cannot
      // have been written to today (the email layer prints this stamp as the
      // last payment date). One day of slack absorbs boundary rounding.
      const expires = definition.properties.subscription.expires;
      if (expires?.timestampUNIX && expires.timestampUNIX <= Math.floor(Date.now() / 1000)) {
        assert.ok(payment.updatedBy.date.timestampUNIX <= expires.timestampUNIX + 86400, `Persona '${key}' ended ${expires.timestamp} but its last write claims ${payment.updatedBy.date.timestamp}`);
      }
    }
  });

  // A Premium persona with a resolved plan and no provider record is skipped
  // by every payment-gated surface: the billing panel offers the winback
  // discount only where a provider and its resource can apply it
  // (core/js/pages/dashboard/account/sections/billing.js).
  test('the-premium-persona-is-a-real-subscriber', async (t) => {
    const { config } = await emulator();
    if (!paidPlan(config)) {
      return t.skip('No paid subscription product configured in this brand');
    }

    const subscription = getAccountDefinitions('example.com', config)['premium-active'].properties.subscription;
    const payment = subscription.payment;

    assert.strictEqual(subscription.status, 'active', 'The Premium persona holds a live subscription');
    assert.strictEqual(subscription.product.id, getFirstPaidProduct(config).id, 'The Premium persona holds the catalog\'s paid plan');
    assert.strictEqual(subscription.cancellation.pending, false, 'Nothing has been cancelled: this is the steady-state subscriber');

    // The winback pitch's own gate, asserted as the gate reads it.
    assert.ok(payment.provider && payment.resourceId, 'A payment-gated surface must be able to reach this persona at its provider');
    assert.strictEqual(payment.provider, 'test', 'The persona is held at the TEST provider: demo-safe, never a live one');

    assert.ok(payment.startDate.timestampUNIX < Math.floor(Date.now() / 1000), 'The persona subscribed in the past, not this instant');
    assert.ok(payment.price > 0, 'The persona pays what the catalog charges');

    // And the purchase behind it exists, like any real subscriber's.
    const fixture = buildOrderFixture('premium-active', config);

    assert.ok(fixture, 'The Premium persona names an order, so it must have one');
    assert.strictEqual(fixture.doc.owner, '_test-premium-active', 'The order belongs to the Premium persona');
    assert.strictEqual(fixture.doc.unified.status, 'active', 'The order records the live subscription it bought');
  });

  // The referrals an established account has earned, in the shape a signup
  // writes: a client-side fixture can invent any shape, and nobody can tell
  // while no persona carries one.
  test('referrers-carry-the-referrals-a-signup-writes', async () => {
    const { config } = await emulator();
    const definitions = getAccountDefinitions('example.com', config);
    const byUid = new Map(Object.values(definitions).map((definition) => [definition.uid, definition]));
    const referrers = Object.entries(definitions).filter(([, definition]) => (definition.properties.affiliate?.referrals || []).length > 0);
    const nowUNIX = Math.floor(Date.now() / 1000);

    assert.ok(referrers.length > 0, 'The seeder must define personas that referred somebody');

    for (const [key, definition] of referrers) {
      const referrals = definition.properties.affiliate.referrals;
      const converted = [];
      const pending = [];

      assert.ok(referrals.length > 1, `Persona '${key}' should carry a few referrals, not one`);

      for (const referral of referrals) {
        // The record processAffiliate appends (routes/user/signup/post.js):
        // a uid and an ISO timestamp, and nothing else. A seed with extra
        // fields would let a reader lean on data no real referral has.
        assert.deepStrictEqual(Object.keys(referral).sort(), ['timestamp', 'uid'], `Persona '${key}' must record referrals exactly as a signup writes them`);

        const at = Math.floor(new Date(referral.timestamp).getTime() / 1000);

        assert.ok(at > 0, `Persona '${key}' has a referral with an unreadable timestamp (${referral.timestamp})`);
        assert.ok(at < nowUNIX, `Persona '${key}' has a referral dated in the future`);

        // The referred account exists: the panel prints the uid, and a
        // referral pointing at nobody is a uid the emulator cannot resolve.
        const referred = byUid.get(referral.uid);

        assert.ok(referred, `Persona '${key}' referred ${referral.uid}, which is no seeded persona`);

        const isConverted = referred.properties.subscription?.product?.id !== 'basic'
          || Boolean(referred.properties.subscription?.payment?.orderId);

        (isConverted ? converted : pending).push(referral.uid);
      }

      // A real referral list is mixed: some of the people who signed up went
      // on to subscribe and some never did. Conversion is a fact about the
      // REFERRED account (the referral record itself carries no status), so
      // the mix only exists when the referrals name real personas.
      assert.ok(converted.length > 0, `Persona '${key}' referred nobody who ever subscribed`);
      assert.ok(pending.length > 0, `Persona '${key}' referred nobody who is still on the free tier`);
    }
  });

  // And they are the DEDICATED referrer's alone. A persona
  // demonstrates exactly its own scenario: premium-active is the steady-state
  // subscriber QA signs in as, and an affiliate list on it is a second story
  // told by an account that exists to tell the billing one.
  test('only-the-referrer-persona-carries-referrals', async () => {
    const { config } = await emulator();
    const definitions = getAccountDefinitions('example.com', config);
    const carriers = Object.entries(definitions)
      .filter(([, definition]) => (definition.properties.affiliate?.referrals || []).length > 0)
      .map(([key]) => key);

    assert.deepStrictEqual(carriers, ['referrer'], 'The referrer persona is the only account seeded with referrals');
    assert.strictEqual((definitions['premium-active'].properties.affiliate?.referrals || []).length, 0, 'The Premium persona demonstrates a subscription, not an affiliate link');

    // The inbound half obeys the same rule: being referred is the
    // referred persona's ONE state, so it is the only account seeded with an
    // affiliate attribution; a second one would be a persona telling the
    // referral story on the side of the story it was built for.
    const attributed = Object.entries(definitions)
      .filter(([, definition]) => definition.properties.attribution?.affiliate?.code)
      .map(([key]) => key);

    assert.deepStrictEqual(attributed, ['referred'], 'The referred persona is the only account seeded as having come in through a referral');

    // The one that DOES carry them stays a full realistic account, and its
    // dates stay the shape a signup writes: the account page reads the
    // timestamp as an ISO STRING, and epoch millis render every row as
    // `NaN years ago`.
    const referrals = definitions.referrer.properties.affiliate.referrals;

    assert.ok(referrals.length >= 3, `The referrer persona must carry a real list of referrals (got ${referrals.length})`);

    for (const referral of referrals) {
      assert.strictEqual(typeof referral.timestamp, 'string', `Referral ${referral.uid} must be dated with the ISO string a signup writes, never epoch millis`);
      assert.match(referral.timestamp, /^\d{4}-\d{2}-\d{2}T/, `Referral ${referral.uid} is dated '${referral.timestamp}', which no signup would write`);
    }
  });

  // The OTHER half of the referral pair. A referral is two facts in two docs:
  // the record on the referrer's list, and the attribution on the account that
  // arrived through the link. Seeding both gives the INBOUND surfaces ("you
  // were referred by") a persona, and lets a test see the halves drift.
  test('the-referred-persona-is-the-inbound-half-of-the-pair', async () => {
    const { config } = await emulator();
    const definitions = getAccountDefinitions('example.com', config);
    const referred = definitions.referred;

    assert.ok(referred, 'The seeder must define the persona that came in through a referral');

    const affiliate = referred.properties.attribution?.affiliate;

    // The block routes/user/signup writes from the request, exactly as the
    // account schema defines it (packages/account/src/schema.js): a code, a
    // click stamp, and where it was clicked. Extra fields would let a reader
    // lean on data no signup has ever written.
    assert.deepStrictEqual(Object.keys(affiliate || {}).sort(), ['code', 'page', 'timestamp', 'url'], 'The referred persona must carry attribution.affiliate exactly as a signup writes it');
    assert.strictEqual(affiliate.code, definitions.referrer.properties.affiliate.code, 'The referred persona came in through the REFERRER persona\'s own code');
    assert.ok(affiliate.url.endsWith(`ref=${affiliate.code}`), `The link it arrived on carries the code (got ${affiliate.url})`);
    assert.ok(affiliate.page, 'The referred persona records the page it landed on');

    // The two halves are ONE event: the referrer's record for this account
    // and the account's own attribution are dated the same instant, which is
    // the only way a pair could have come from a single signup.
    const outbound = definitions.referrer.properties.affiliate.referrals.find((referral) => referral.uid === referred.uid);

    assert.ok(outbound, 'The referrer\'s outbound list must include the account it referred');
    assert.strictEqual(outbound.timestamp, affiliate.timestamp, 'Both halves of the referral are dated the same signup');
    assert.match(affiliate.timestamp, /^\d{4}-\d{2}-\d{2}T/, `The click is dated with the ISO string a signup writes (got ${affiliate.timestamp})`);

    // ONE distinguishing state: it was referred. It is a full realistic
    // account around that (the exhaustive leaf sweep is
    // 'every-persona-is-a-full-account' above), and it tells no second story: no billing history, no referrals of its own.
    assert.ok(referred.properties.personal.name.first, 'The referred persona is a real person, not a bare account');
    assert.ok(referred.properties.activity.geolocation.city, 'The referred persona signed up from somewhere');
    assert.strictEqual(referred.properties.subscription.product.id, 'basic', 'The referred persona demonstrates a referral, not a purchase');
    assert.strictEqual(buildOrderFixture('referred', config), null, 'The referred persona bought nothing, so it has no order behind it');
    assert.strictEqual((referred.properties.affiliate?.referrals || []).length, 0, 'The referred persona is the referred one: it has referred nobody');
  });

  // The devices an account is signed in on. Sessions are the one part
  // of an account that lives OUTSIDE the user doc (a Realtime Database record
  // an app writes while it is signed in), so account creation alone leaves the
  // security panel showing the browser in front of you and nothing else.
  test('personas-are-signed-in-on-their-other-devices', async () => {
    const withSessions = Object.keys(TEST_ACCOUNTS)
      .map((key) => [key, buildSessionFixtures(key, TEST_ACCOUNTS)])
      .filter(([, sessions]) => sessions);
    const nowUNIX = Math.floor(Date.now() / 1000);

    assert.ok(withSessions.length > 0, 'The seeder must define personas that are signed in somewhere');

    for (const [key, sessions] of withSessions) {
      const ids = Object.keys(sessions);
      const platforms = new Set();

      assert.ok(ids.length >= 2 && ids.length <= 3, `Persona '${key}' should carry 2-3 devices (got ${ids.length})`);

      for (const id of ids) {
        const session = sessions[id];

        // The route finds a user's sessions with `orderByChild('uid')`
        // (routes/user/sessions/get.js), so a record whose uid is not the
        // persona's is a session nothing will ever return.
        assert.strictEqual(session.uid, TEST_ACCOUNTS[key].uid, `Session ${id} must belong to persona '${key}'`);

        assert.ok(session.platform, `Session ${id} must name the platform it runs on: the panel renders the device from it`);
        assert.ok(session.ip, `Session ${id} must record where it connected from`);
        assert.ok(session.timestampUNIX > 0, `Session ${id} must record when it last checked in`);
        assert.ok(session.timestampUNIX < nowUNIX, `Session ${id} checked in from the future`);

        // ACTIVE sessions: a device that last checked in a month ago is not
        // somebody who is signed in right now.
        assert.ok(session.timestampUNIX > nowUNIX - (7 * 86400), `Session ${id} is too stale to read as an active session`);

        platforms.add(session.platform);
      }

      assert.strictEqual(platforms.size, ids.length, `Persona '${key}' should be signed in on ${ids.length} DIFFERENT devices`);

      // The ids are derived from the persona, so a re-seed replaces the same
      // records instead of piling a second set on top of them.
      assert.deepStrictEqual(Object.keys(buildSessionFixtures(key, TEST_ACCOUNTS)), ids, `Persona '${key}' must seed the same session ids on every boot`);
    }
  });
});

/**
 * The leaves a REAL user doc carries a value in — the sections `routes/user/signup`
 * fills from the request (`activity`) and the person fills in about themselves
 * (`personal`). Every one of them is a field some surface renders.
 */
const REAL_ACCOUNT_LEAVES = [
  'personal.name.first',
  'personal.name.last',
  'personal.gender',
  'personal.location.country',
  'personal.location.region',
  'personal.location.city',
  'personal.location.postalCode',
  'personal.location.street',
  'personal.company.name',
  'personal.company.position',
  'personal.telephone.countryCode',
  'activity.geolocation.ip',
  'activity.geolocation.continent',
  'activity.geolocation.country',
  'activity.geolocation.region',
  'activity.geolocation.city',
  'activity.client.language',
  'activity.client.device',
  'activity.client.platform',
  'activity.client.browser',
  'activity.client.runtime',
  'activity.client.userAgent',
  'activity.client.url',
];

/**
 * Read a dotted path off an object, undefined for anything missing on the way.
 */
function leafAt(source, path) {
  return path.split('.').reduce((value, segment) => (value === undefined || value === null ? value : value[segment]), source);
}

/**
 * The catalog's first plan that is actually for sale. A brand that sells nothing
 * has no billing data for its personas to carry — the suite skips rather than
 * failing a brand for a feature it does not use.
 */
function paidPlan(config) {
  return (config.payment?.products || []).find((product) => product.id !== 'basic' && product.prices) || null;
}

/**
 * A second plan for sale, so a persona can be stood on one the catalog default
 * would never resolve to. A brand selling a single plan has none.
 */
function otherPaidPlan(config) {
  const first = paidPlan(config);

  return (config.payment?.products || []).find((product) => {
    return product.type === 'subscription' && product.prices && product.id !== first?.id;
  }) || null;
}

/**
 * A seeded subscription represents a purchase when it holds a paid plan, or when
 * it carries the record of one it has since lapsed from (a provider, a resource,
 * an order).
 */
function isPurchase(subscription) {
  if (!subscription) {
    return false;
  }

  const payment = subscription.payment || {};

  return subscription.product?.id !== 'basic'
    || Boolean(payment.provider || payment.resourceId || payment.orderId);
}

/**
 * The catalog entry for the plan a persona bought — the plan it holds, or the
 * paid plan it lapsed from back to basic.
 */
function planBought(subscription, config) {
  const products = config.payment?.products || [];
  const paidProduct = getFirstPaidProduct(config);
  const id = subscription.product?.id !== 'basic' ? subscription.product?.id : paidProduct.id;

  return products.find((product) => product.id === id && product.prices) || null;
}
