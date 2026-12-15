/**
 * The opt-in real-Stripe test lane: real test-mode objects, webhook deliveries
 * and signatures, forwarded into the local emulator by the Stripe CLI. The gate,
 * the fixtures and how to run it: docs/backend/test-framework.md.
 *
 * Only `--lane=stripe-live` opens it, and a run the gate refuses prints ONE line
 * and exits clean. The `sk_test_` check is the only thing between this lane and a
 * live account. NOTHING here ever prints a secret: a refusal names the KEY and the
 * fix, and the signing secret reaches the child process by env.
 */
const path = require('path');
const { commandOnPath } = require('@omega.js/devkit/command-path');
const { spawnOnPath } = require('../../utils/spawn-shell');
const { stripeListenArgs } = require('../../utils/stripe-listen');
const chalk = require('chalk').default;

const { assertDeclaredLane } = require('../../../utils/test-lanes.js');

// The lane's name, as `--lane=` spells it, is this module's own FILE NAME, and
// the assert proves it against the declared list (src/utils/test-lanes.js): a
// rename that missed the list fails here instead of leaving the lane unreachable.
const LANE = assertDeclaredLane(path.basename(__filename, '.js'));

// What a Stripe TEST secret key looks like. Restricted keys (`rk_test_`) are
// deliberately excluded: the lane creates products and prices, and a restricted
// key would fail deep inside the fixture step instead of at the gate.
const TEST_KEY_PREFIX = 'sk_test_';

// The tag every object this lane creates carries, and the key a rerun finds it by
const FIXTURE_TAG_KEY = 'omega_lane';

// Config frequency → Stripe recurring interval, the same map resolvePriceId uses
const FREQUENCY_TO_INTERVAL = { daily: 'day', weekly: 'week', monthly: 'month', annually: 'year' };

/**
 * Can this lane run here?
 *
 * A pure decision over the two facts that gate it, so the answer is testable
 * without a Stripe account and without the CLI installed. The `reason` is the one
 * line a skipped run prints, and it never contains a credential.
 *
 * @param {object} options
 * @param {object} options.env - The env READER of the run (envReader), not an env object
 * @param {boolean} options.hasStripeCli - Whether `stripe` is on PATH
 * @returns {{ ok: boolean, reason: string, key?: string }} The decision; `key` only when ok
 */
function resolveGate({ env: reader, hasStripeCli }) {
  let key;

  try {
    key = reader.get('STRIPE_SECRET_KEY');
  } catch (error) {
    // A reader fault (an undeclared key, a missing one) is surfaced as a SKIP,
    // not a failure: a lane that cannot prove which account it would touch must
    // not merely fail, it must not run.
    return { ok: false, reason: error.message };
  }

  if (!key) {
    return {
      ok: false,
      reason: 'no Stripe secret is configured — put the TEST key (sk_test_…) in STRIPE_SECRET_KEY in the brand\'s .env.testing overlay',
    };
  }

  if (!key.startsWith(TEST_KEY_PREFIX)) {
    return {
      ok: false,
      reason: `the resolved Stripe secret is not a test secret key (expected ${TEST_KEY_PREFIX}…) — this lane creates products, prices and subscriptions, so it runs against a TEST account or not at all`,
    };
  }

  if (!hasStripeCli) {
    return {
      ok: false,
      reason: 'the Stripe CLI is not installed — this lane forwards real webhooks with `stripe listen` and fires events with `stripe trigger` (https://stripe.com/docs/stripe-cli)',
    };
  }

  return { ok: true, reason: 'ready', key: key };
}

/**
 * Is the Stripe CLI on PATH?
 *
 * The path is REPORTED (the lane hands it down as STRIPE_CLI_PATH so a run says
 * which CLI it found), never spawned — every spawn below names `stripe` bare and
 * lets the host resolve it.
 *
 * @param {object} [options] - `env`, as commandOnPath takes it
 * @returns {string|null} Its path, or null when it is not installed
 */
function findStripeCli(options) {
  return commandOnPath('stripe', options);
}

/**
 * What this lane needs to exist in Stripe for a brand's catalogue
 *
 * `resolvePriceId()` finds a price by INTERVAL and AMOUNT among a product's active
 * prices, so a fixture must match the config to the cent. Pure, and a product the
 * lane cannot represent is named, never silently skipped.
 *
 * @param {object[]} products - `config.payment.products`
 * @param {string} currency - `config.payment.currency`
 * @returns {{ fixtures: object[], unsupported: object[] }} What to create, and what could not be mapped
 */
function planFixtures(products, currency) {
  const fixtures = [];
  const unsupported = [];

  for (const product of products || []) {
    if (product.id === 'basic' || product.archived) {
      continue;
    }

    const type = product.type || 'subscription';
    const prices = product.prices || {};

    if (type === 'subscription') {
      for (const [frequency, amount] of Object.entries(prices)) {
        const interval = FREQUENCY_TO_INTERVAL[frequency];

        if (!interval) {
          unsupported.push({ productId: product.id, reason: `unknown frequency '${frequency}'` });
          continue;
        }

        fixtures.push({
          productId: product.id,
          name: product.name || product.id,
          stripeProductId: product.stripe?.productId || null,
          interval: interval,
          frequency: frequency,
          // Stripe counts in the currency's MINOR unit, and resolvePriceId
          // compares `unit_amount` against exactly this arithmetic
          unitAmount: Math.round(Number(amount) * 100),
          currency: (currency || 'USD').toLowerCase(),
        });
      }

      continue;
    }

    if (!prices.once && prices.once !== 0) {
      unsupported.push({ productId: product.id, reason: 'a one-time product with no `once` price' });
      continue;
    }

    fixtures.push({
      productId: product.id,
      name: product.name || product.id,
      stripeProductId: product.stripe?.productId || null,
      interval: null,
      frequency: 'once',
      unitAmount: Math.round(Number(prices.once) * 100),
      currency: (currency || 'USD').toLowerCase(),
    });
  }

  return { fixtures, unsupported };
}

/**
 * Does an existing Stripe price already satisfy a planned fixture?
 *
 * The idempotency rule, kept beside the plan that produces it and pure for the
 * same reason: a rerun must REUSE what the first run made. The comparison is the
 * one `resolvePriceId()` performs, so "already satisfied" and "will resolve" are
 * the same question asked once.
 *
 * @param {object} fixture - One entry from planFixtures()
 * @param {object[]} prices - The product's active Stripe prices
 * @returns {object|null} The price that satisfies it, or null
 */
function findSatisfyingPrice(fixture, prices) {
  return (prices || []).find((price) => {
    if (price.unit_amount !== fixture.unitAmount) {
      return false;
    }

    return fixture.interval
      ? price.recurring?.interval === fixture.interval
      : !price.recurring;
  }) || null;
}

/**
 * Create the products and prices this lane needs, reusing anything already there
 *
 * @param {object} options
 * @param {object} options.stripe - An initialized Stripe SDK client
 * @param {object[]} options.fixtures - From planFixtures()
 * @param {function} options.log - Where progress goes
 * @returns {Promise<object[]>} Each fixture with the ids it resolved to
 */
async function ensureFixtures({ stripe, fixtures, log }) {
  const resolved = [];
  const productCache = new Map();

  for (const fixture of fixtures) {
    let productId = fixture.stripeProductId || productCache.get(fixture.productId) || null;

    if (!productId) {
      // The tag is what makes a rerun idempotent: the lane's own products are
      // the ones carrying it, and nothing else in the account is touched.
      const search = await stripe.products.search({
        query: `active:'true' AND metadata['${FIXTURE_TAG_KEY}']:'${fixture.productId}'`,
        limit: 1,
      });

      productId = search.data[0]?.id || null;
    }

    if (!productId) {
      const created = await stripe.products.create({
        name: fixture.name,
        metadata: { [FIXTURE_TAG_KEY]: fixture.productId },
      });

      productId = created.id;
      log(`created Stripe product ${productId} for ${fixture.productId}`);
    }

    productCache.set(fixture.productId, productId);

    const prices = [];
    for await (const price of stripe.prices.list({ product: productId, active: true, limit: 100 })) {
      prices.push(price);
    }

    let price = findSatisfyingPrice(fixture, prices);

    if (!price) {
      price = await stripe.prices.create({
        product: productId,
        currency: fixture.currency,
        unit_amount: fixture.unitAmount,
        ...(fixture.interval ? { recurring: { interval: fixture.interval } } : {}),
        metadata: { [FIXTURE_TAG_KEY]: fixture.productId },
      });

      log(`created Stripe price ${price.id} for ${fixture.productId}/${fixture.frequency}`);
    } else {
      log(`reusing Stripe price ${price.id} for ${fixture.productId}/${fixture.frequency}`);
    }

    resolved.push({ ...fixture, stripeProductId: productId, priceId: price.id });
  }

  return resolved;
}

/**
 * Start `stripe listen`, forwarding real deliveries into the local webhook route.
 * Resolves once the CLI reports itself ready, so no trigger fires before the tunnel exists.
 * @param {object} options
 * @param {string} options.apiKey - The test secret key
 * @param {string} options.forwardUrl - The local webhook endpoint
 * @param {function} options.log - Where the CLI's own lines go
 * @param {number} [options.timeoutMs] - How long to wait for readiness
 * @param {object} [options.run] - The run's hearStop
 * @param {object} [options.env] - The environment the CLI runs in and is found on (default: process.env)
 * @returns {Promise<{ stop: function }>}
 */
function startForwarding({ apiKey, forwardUrl, log, timeoutMs = 30000, run, env = process.env }) {
  return new Promise((resolve, reject) => {
    const { child, closed } = spawnOnPath('stripe', stripeListenArgs({ forwardUrl, apiKey }), {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      ownGroup: true,
      stop: run,
    });

    let settled = false;
    const stop = () => { try { child.kill(); } catch (error) { /* already gone */ } };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      stop();
      reject(new Error(`stripe listen did not report itself ready within ${timeoutMs}ms`));
    }, timeoutMs);

    const onLine = (line) => {
      const ready = isReadyLine(line);

      if (ready && !settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ stop });
        return;
      }

      // The ready line is the ONE line held back — it carries the CLI's own
      // signing secret, which nothing here reads and nothing may print.
      // Everything else is the CLI narrating deliveries, which is what a human
      // watching this lane wants.
      if (!ready) {
        log(line);
      }
    };

    const consume = (stream) => stream.on('data', (data) => {
      data.toString().split('\n').map((l) => l.trim()).filter(Boolean).forEach(onLine);
    });

    consume(child.stdout);
    consume(child.stderr);

    closed.catch((error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
  });
}

/**
 * Whether a line of `stripe listen` output is the one announcing the tunnel is up
 *
 * @param {string} line - One line of CLI output
 * @returns {boolean}
 */
function isReadyLine(line) {
  return /Ready!/.test(`${line}`);
}

/**
 * The local endpoint Stripe forwards to
 *
 * @param {object} options
 * @param {number} options.hostingPort - The resolved hosting port
 * @param {string} options.webhookKey - OMEGA_WEBHOOK_KEY, the route's shared param
 * @returns {string}
 */
function forwardUrl({ hostingPort, webhookKey }) {
  return `http://localhost:${hostingPort}/omega/payments/webhook?provider=stripe&key=${webhookKey}`;
}

/**
 * Fire one Stripe event through the forwarder.
 * For the events with no other way in: a dispute, a failed renewal, a trial ending.
 * Stripe's own fixture objects carry no `metadata.uid`, and the pipeline refuses an
 * event it cannot attribute, so a trigger takes the overrides that put one on.
 * @param {object} options
 * @param {string} options.apiKey - The test secret key
 * @param {string} options.event - The event type to trigger
 * @param {string[]} [options.overrides] - `--override`/`--add` arguments, e.g. `subscription:metadata.uid=…`
 * @param {object} [options.env] - The environment the CLI runs in and is found on (default: process.env)
 * @returns {Promise<void>}
 */
async function trigger({ apiKey, event, overrides = [], env = process.env }) {
  const args = ['trigger', event, '--api-key', apiKey];

  for (const override of overrides) {
    args.push('--add', override);
  }

  const { child, closed } = spawnOnPath('stripe', args, { env, stdio: ['ignore', 'pipe', 'pipe'], ownGroup: true });
  let stderr = '';
  child.stderr.on('data', (data) => { stderr += data.toString(); });

  const { code } = await closed;
  if (code !== 0) throw new Error(`stripe trigger ${event} exited ${code}: ${stderr.trim()}`);
}

/**
 * The one line a skipped lane prints
 *
 * @param {string} reason - From resolveGate()
 * @returns {string}
 */
function skipLine(reason) {
  return chalk.yellow(`  ⏭  Lane --lane=${LANE} SKIPPED: ${reason}`);
}

module.exports = {
  LANE,
  TEST_KEY_PREFIX,
  FIXTURE_TAG_KEY,
  FREQUENCY_TO_INTERVAL,
  resolveGate,
  findStripeCli,
  planFixtures,
  findSatisfyingPrice,
  ensureFixtures,
  startForwarding,
  isReadyLine,
  forwardUrl,
  trigger,
  skipLine,
};
