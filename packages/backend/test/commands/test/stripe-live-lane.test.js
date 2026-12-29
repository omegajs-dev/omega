/**
 * Test: the opt-in real-Stripe lane's gate and its fixture plan, both pure, so
 * testable with no account, no CLI and no network. The GATE is the safety
 * property: every refusal is pinned (no key, a key not test-shaped, a missing
 * CLI), each naming the KEY and the fix and never the value. The FIXTURE PLAN is
 * the correctness property: `resolvePriceId()` matches a price by interval, amount
 * and currency alone, so a plan a cent off makes fixtures that can never resolve.
 *
 * Run (from packages/backend): npm test -- test/commands/test/stripe-live-lane.test.js
 */
const lane = require('../../../dist/cli/commands/test-lanes/stripe-live.js');
const TestCommand = require('../../../dist/cli/commands/test.js');
const { envReader } = require('../../../dist/omega/libraries/env.js');
const { STRIPE_API_VERSION } = require('../../../dist/vendor/config/index.js');
const { recordTools, NO_RECORDED_TOOLS } = require('../../../dist/vendor/devkit/test/recorded-tools.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, captureConsole } = require('@omega.js/backend/test');

/** The ONE env reader, over an env of the case's own that holds this Stripe secret */
const reader = (secret) => envReader({ env: { STRIPE_SECRET_KEY: secret } });

/** The same reader over an env that cannot be read: the schema declares the key, so nothing else makes the reader throw */
const faultyReader = () => envReader({
  env: { get STRIPE_SECRET_KEY() { throw new Error('STRIPE_SECRET_KEY could not be read'); } },
});

const CATALOGUE = [
  { id: 'basic', name: 'Basic', type: 'subscription' },
  { id: 'premium', name: 'Premium', type: 'subscription', unitAmount: { monthly: 499, annually: 4999 } },
  { id: 'credits', name: 'Credits', type: 'one-time', unitAmount: { once: 950 } },
  { id: 'legacy', name: 'Legacy', type: 'subscription', unitAmount: { monthly: 100 }, archived: true },
];

describe('The stripe-live lane: the gate that keeps it shut, and the fixtures it plans', () => {
  // ─── The gate ───
  test('a-test-key-and-a-cli-open-the-lane', async () => {
    const decision = lane.resolveGate({ env: reader('sk_test_abc123'), hasStripeCli: true });

    assert.strictEqual(decision.ok, true, 'a test secret key with the CLI installed is the whole requirement');
    assert.strictEqual(decision.key, 'sk_test_abc123', 'and the resolved key rides along, so nothing reads it twice');
  });

  test('no-key-keeps-the-lane-shut', async () => {
    for (const answer of [undefined, null, '']) {
      const decision = lane.resolveGate({ env: reader(answer), hasStripeCli: true });

      assert.strictEqual(decision.ok, false, `a ${JSON.stringify(answer)} secret must not open the lane`);
      assert.ok(decision.reason.includes('.env.testing'), `the skip line names the overlay to put the key in, got: ${decision.reason}`);
    }
  });

  test('a-live-key-keeps-the-lane-shut', async () => {
    // The `.env.testing` overlay is where a test credential goes, and the
    // reader trusts every value. The `sk_test_` gate below is the ONLY latch
    // keeping a live key out of a lane that creates subscriptions, so it is
    // pinned against every live shape a Stripe key can carry.
    for (const live of ['sk_live_abc123', 'rk_live_abc123']) {
      const decision = lane.resolveGate({ env: reader(live), hasStripeCli: true });

      assert.strictEqual(decision.ok, false, `${live} must never open a lane that creates subscriptions`);
      assert.ok(decision.reason.includes('sk_test_'), `the skip line names what it wanted, got: ${decision.reason}`);
    }

    // A reader FAULT is surfaced as a skip too, not a crash
    const faulted = lane.resolveGate({ env: faultyReader(), hasStripeCli: true });

    assert.strictEqual(faulted.ok, false, 'a lane that cannot resolve its key must not run');
    assert.ok(faulted.reason.includes('STRIPE_SECRET_KEY'), `the skip line carries the reader's own words, got: ${faulted.reason}`);
  });

  test('anything-that-is-not-a-test-secret-key-keeps-the-lane-shut', async () => {
    // The shapes a key slot picks up in practice: a restricted key (cannot
    // create products), a publishable key (pasted from the wrong line), a
    // live key the reader was never asked about.
    for (const key of ['rk_test_abc', 'pk_test_abc', 'sk_live_abc', 'whsec_abc', 'nonsense']) {
      const decision = lane.resolveGate({ env: reader(key), hasStripeCli: true });

      assert.strictEqual(decision.ok, false, `${key.split('_')[0]}_… must not open the lane`);
      assert.ok(decision.reason.includes(lane.TEST_KEY_PREFIX), `the skip line says what shape is required, got: ${decision.reason}`);
    }
  });

  test('no-stripe-cli-keeps-the-lane-shut', async () => {
    const decision = lane.resolveGate({ env: reader('sk_test_abc123'), hasStripeCli: false });

    assert.strictEqual(decision.ok, false, 'the lane forwards with the CLI: without it there is nothing to forward');
    assert.ok(decision.reason.includes('stripe.com/docs/stripe-cli'), `the skip line says how to install it, got: ${decision.reason}`);
  });

  test('no-refusal-ever-prints-the-secret', async () => {
    // The one rule that outranks helpfulness here. Every reason is a line a
    // human reads out of a terminal, and terminals get pasted into issues.
    const secret = 'sk_live_SUPERSECRETVALUE';

    for (const key of [secret, 'rk_test_ANOTHERSECRET', 'pk_test_THIRDSECRET']) {
      const decision = lane.resolveGate({ env: reader(key), hasStripeCli: true });

      assert.strictEqual(decision.ok, false, `${key} should be refused`);
      assert.ok(!decision.reason.includes(key), `the skip line must never quote the credential, got: ${decision.reason}`);
    }

    assert.ok(!lane.skipLine('a reason').includes('sk_'), 'and the printed line carries only the reason');
  });

  // ─── The fixture plan ───
  test('the-plan-covers-every-price-a-brand-configures', async () => {
    const { fixtures } = lane.planFixtures(CATALOGUE, 'USD');
    const ids = fixtures.map((f) => `${f.productId}/${f.frequency}`).sort();

    assert.deepStrictEqual(ids, ['credits/once', 'premium/annually', 'premium/monthly'], 'every priced, unarchived, non-basic product needs a fixture, and basic and archived need none');
  });

  test('the-plan-matches-what-resolvePriceId-looks-for', async () => {
    // The whole point: resolvePriceId() compares `unit_amount` with the config's
    // own number, `currency` with the brand's and `recurring.interval` with the
    // mapped frequency. A fixture that does not carry exactly those can never
    // be found, however correct it looks in the dashboard.
    const { fixtures } = lane.planFixtures(CATALOGUE, 'USD');

    const monthly = fixtures.find((f) => f.productId === 'premium' && f.frequency === 'monthly');
    assert.strictEqual(monthly.unitAmount, 499, 'the config\'s number goes to Stripe as it is');
    assert.strictEqual(monthly.interval, 'month', 'monthly maps to Stripe\'s `month`');

    const annually = fixtures.find((f) => f.frequency === 'annually');
    assert.strictEqual(annually.unitAmount, 4999, 'and so does the yearly one');
    assert.strictEqual(annually.interval, 'year', 'annually maps to Stripe\'s `year`, not `annual`');

    const once = fixtures.find((f) => f.frequency === 'once');
    assert.strictEqual(once.unitAmount, 950, 'and that of a thing bought once');
    assert.strictEqual(once.interval, null, 'a one-time price has no recurring interval at all');

    assert.ok(fixtures.every((f) => f.currency === 'usd'), 'Stripe wants the currency lower-cased');
  });

  test('a-product-the-plan-cannot-represent-is-named-not-dropped', async () => {
    const { fixtures, unsupported } = lane.planFixtures([
      { id: 'odd', name: 'Odd', type: 'subscription', unitAmount: { fortnightly: 300 } },
      { id: 'empty', name: 'Empty', type: 'one-time', unitAmount: {} },
    ], 'USD');

    assert.strictEqual(fixtures.length, 0, 'neither can be represented');
    assert.strictEqual(unsupported.length, 2, 'and both are reported rather than silently skipped');
    assert.ok(unsupported[0].reason.includes('fortnightly'), `the reason names the frequency, got: ${unsupported[0].reason}`);
    assert.ok(unsupported[1].reason.includes('once'), `the reason names the missing price, got: ${unsupported[1].reason}`);
  });

  // ─── Idempotency ───
  test('an-existing-price-satisfies-a-fixture-so-a-rerun-creates-nothing', async () => {
    const [monthly] = lane.planFixtures([CATALOGUE[1]], 'USD').fixtures;

    const existing = [
      { id: 'price_wrong_amount', unit_amount: 500, currency: 'usd', recurring: { interval: 'month' } },
      { id: 'price_wrong_interval', unit_amount: 499, currency: 'usd', recurring: { interval: 'year' } },
      { id: 'price_wrong_currency', unit_amount: 499, currency: 'eur', recurring: { interval: 'month' } },
      { id: 'price_right', unit_amount: 499, currency: 'usd', recurring: { interval: 'month' } },
    ];

    assert.strictEqual(lane.findSatisfyingPrice(monthly, existing).id, 'price_right', 'a rerun reuses the price the first run made');
    assert.strictEqual(lane.findSatisfyingPrice(monthly, []), null, 'and a first run finds nothing to reuse');
    assert.strictEqual(lane.findSatisfyingPrice(monthly, [{ id: 'price_once', unit_amount: 499, currency: 'usd' }]), null, 'a one-time price never satisfies a recurring fixture, however right the amount');
  });

  test('a-one-time-fixture-is-satisfied-only-by-a-non-recurring-price', async () => {
    const [once] = lane.planFixtures([CATALOGUE[2]], 'USD').fixtures;

    assert.strictEqual(lane.findSatisfyingPrice(once, [{ id: 'price_sub', unit_amount: 950, currency: 'usd', recurring: { interval: 'month' } }]), null, 'a subscription price is not a one-time price');
    assert.strictEqual(lane.findSatisfyingPrice(once, [{ id: 'price_once', unit_amount: 950, currency: 'usd' }]).id, 'price_once', 'a bare price at the right amount is');
  });

  // ─── The forwarder's readiness ───
  test('the-forwarder-is-ready-only-on-the-cli-line-that-says-so', async () => {
    // The tunnel exists only once `stripe listen` says it does: resolving
    // earlier would let a trigger fire into nothing. That same line also
    // carries the CLI's signing secret, which is why it is never logged.
    assert.strictEqual(lane.isReadyLine('> Ready! You are using Stripe API Version [2024-06-20]. Your webhook signing secret is whsec_abc123XYZ (^C to quit)'), true, 'the ready line opens the gate');
    assert.strictEqual(lane.isReadyLine('2026-08-25 22:00:00  --> customer.subscription.created [evt_1]'), false, 'a delivery line does not');
    assert.strictEqual(lane.isReadyLine(''), false, 'and neither does an empty one');
  });

  // ─── The lane stays shut to the default run ───
  test('the-lanes-suites-are-unreachable-without-the-gate', async () => {
    // The runner keeps test/<lane>/ out of a default run by matching the
    // directory against the lanes the manifest declares. Drift the two
    // apart and the lane either vanishes from every run or joins the
    // default one, a suite hitting a real payment API.
    const { declaredLanes } = require('../../../dist/utils/test-lanes.js');
    const { LANE_ENV } = require('../../../dist/vendor/devkit/test/declared-lanes.js');

    assert.ok(declaredLanes().includes(lane.LANE), `the runner must skip test/${lane.LANE}/ by default; the declared lanes are ${declaredLanes().join(', ')}`);
    assert.strictEqual(LANE_ENV, 'OMEGA_TEST_LANE', 'and the runner reads the open lane off exactly this env var');
  });

  // ─── The API version ───
  test('the-lanes-stripe-client-asks-for-the-stated-version', async (t) => {
    // The fixtures step is the one place the lane's client reaches Stripe, and the
    // forwarder the one place it starts the CLI: each is recorded instead
    captureConsole(t, ['log', 'warn', 'error']);
    const clients = [];
    const command = new TestCommand({ firebaseProjectPath: mkTmp('omega-lane-version-'), argv: { _: [] }, options: {}, env: ownEnv({}) });

    command.lane = {
      laneModule: {
        ...lane,
        ensureFixtures: async ({ stripe }) => clients.push(stripe),
        startForwarding: async () => ({ stop: () => {} }),
      },
      decision: { ok: true, key: 'sk_test_lane_version' },
    };

    await command.startLane({ emulatorPorts: { hosting: 5099 }, webhookKey: '_test-key', payment: { products: [], currency: 'USD' } });

    assert.strictEqual(clients.length, 1, 'the lane builds one client for its fixtures');
    assert.strictEqual(clients[0].getApiField('version'), STRIPE_API_VERSION, 'and every request it makes names the stated version');
  });

  test('the-forwarder-runs-stripe-listen-on-the-latest-version', { skip: NO_RECORDED_TOOLS }, async (t) => {
    // The Stripe CLI takes no exact version: `--latest` is the one that reads the
    // fields the backend reads, and the account's default may be older
    const { env, calls } = recordTools({ stripe: { listen: { stdout: '> Ready! stand-in forwarder\n' } } });

    const { stop } = await lane.startForwarding({
      apiKey: 'sk_test_lane_listen',
      forwardUrl: lane.forwardUrl({ hostingPort: 5099, webhookKey: '_test-key' }),
      log: () => {},
      env,
    });
    t.after(stop);

    const [{ args: argv }] = calls();

    assert.strictEqual(argv[0], 'listen', 'the CLI is started as the forwarder');
    assert.ok(argv.includes('--latest'), `on the latest API version, got: ${argv.filter((arg) => !arg.startsWith('sk_')).join(' ')}`);
  });

  test('the-forward-url-is-the-real-webhook-door', async () => {
    const url = lane.forwardUrl({ hostingPort: 5099, webhookKey: '_test-key' });

    assert.ok(url.startsWith('http://localhost:5099/omega/payments/webhook'), `the lane forwards to the route itself, got ${url}`);
    assert.ok(url.includes('provider=stripe'), 'as the STRIPE provider: the whole point is that nothing is simulated');
    assert.ok(url.includes('key=_test-key'), 'carrying the shared key the route also checks');
  });
});
