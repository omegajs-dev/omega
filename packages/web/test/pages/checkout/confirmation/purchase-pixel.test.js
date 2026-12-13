/**
 * The confirmation page's purchase PIXEL: it fires to GA4, Meta and TikTok, with
 * the dedupe id the server half sends, so each platform counts one purchase.
 *
 * Two traps: checkout sends `frequency=once` for a one-time buy, so the
 * classifier reads the product, never that string; and `?track=true` rides EVERY
 * checkout, so a trial must fire `trial_start`, since two event names never
 * deduplicate.
 *
 * The harness drives the REAL file, catalog, adapters and transport.
 */
const assert = require('node:assert/strict');
const { describe, test, loadModule } = require('@omega.js/web/test');
const fs = require('node:fs');
const path = require('node:path');
const { ANALYTICS_PROVIDERS, clientConfig } = require('../../../../dist/vendor/config/index.js');

const { CORE_DIR } = require('../../../lib/web-target.js');
const CONFIRMATION = path.join(CORE_DIR, 'js', 'pages', 'payment', 'confirmation');
// Loaded over the REAL client analytics module: the catalog, the adapters and
// the guarded transport are the contract under test, never a stub of them.
const TRACKING_ENTRY = path.join(CONFIRMATION, 'modules', 'tracking.js');

/** A page with the pixels loaded and the visitor consented to everything. */
function wirePage(brandConfig) {
  const tracked = [];
  const stored = new Map([
    // The tracking-consent record the banner writes. Without a granted
    // record the marketing category is closed and no pixel may be told anything.
    ['trackingConsent', { analytics: true, marketing: true, region: 'opt-out', version: 1 }],
  ]);

  globalThis.window = {
    location: { pathname: '/payment/confirmation', search: '?track=true', href: 'https://brand.test/payment/confirmation?track=true' },
    history: { replaceState: () => {} },
  };
  globalThis.document = { title: 'Confirmation', cookie: '' };
  const omega = {
    // The build's own bake, so the provider rows ride it as analytics.capabilities
    config: clientConfig(brandConfig),
    storage: {
      get: (key, fallback) => (stored.has(key) ? stored.get(key) : fallback),
      set: (key, value) => stored.set(key, value),
    },
  };

  globalThis.gtag = (...args) => tracked.push(['gtag', ...args]);
  globalThis.fbq = (...args) => tracked.push(['fbq', ...args]);
  globalThis.ttq = { track: (...args) => tracked.push(['ttq', ...args]) };

  return { tracked, stored, omega };
}

// The page global each provider row's pixel answers on
const PIXEL_GLOBAL = { google: 'gtag', meta: 'fbq', tiktok: 'ttq' };

/** The pixel globals of the rows a predicate picks, in row order */
function pixelsOf(predicate) {
  return Object.values(ANALYTICS_PROVIDERS).filter(predicate).map((row) => PIXEL_GLOBAL[row.id]);
}

function clearPage() {
  for (const name of ['gtag', 'fbq', 'ttq', 'window', 'document']) {
    delete globalThis[name];
  }
}

/** The state the page parses out of the provider's redirect. */
function purchaseState(overrides = {}) {
  return {
    orderId: 'ORD-1',
    productId: 'premium',
    productName: 'Premium',
    amount: 19,
    currency: 'USD',
    frequency: 'monthly',
    paymentMethod: 'stripe',
    hasFreeTrial: false,
    ...overrides,
  };
}

async function trackOnce(state, brandConfig = { analytics: { providers: { meta: { id: 'META-1' } } } }) {
  const page = wirePage(brandConfig);

  const tracking = await loadModule(TRACKING_ENTRY, { omega: page.omega });

  tracking.trackPurchaseIfNeeded(state);

  return page;
}

describe('confirmation-purchase-pixel', () => {
  test('the purchase pixel fires to all three, GA4 included', async (t) => {
    t.after(clearPage);

    const { tracked } = await trackOnce(purchaseState());

    assert.deepStrictEqual(tracked.map(([provider]) => provider), pixelsOf(() => true), 'a purchase reaches every provider: GA4 deduplicates against the webhook on transaction_id');
    assert.deepStrictEqual(pixelsOf(() => true), ['gtag', 'fbq', 'ttq']);

    const [google, meta, tiktok] = tracked;
    assert.strictEqual(google[1], 'event');
    assert.strictEqual(google[2], 'purchase');
    assert.strictEqual(google[3].transaction_id, 'ORD-1', 'the id the webhook sends too: GA4 collapses the two halves on it');
    assert.strictEqual(google[3].value, 19, 'and the browser half carries the real amount');
    assert.strictEqual(meta[1], 'track', 'Purchase is one of Meta\'s standard events');
    assert.strictEqual(meta[2], 'Purchase');
    assert.strictEqual(tiktok[1], 'Purchase', 'TikTok retired CompletePayment for its own Purchase');
  });

  test('both halves name the same dedupe id, derived from the order', async (t) => {
    t.after(clearPage);

    const { tracked } = await trackOnce(purchaseState());

    const [, meta, tiktok] = tracked;

    // The backend keys the two browser-twinned events on the ORDER
    // (payments-webhooks/analytics.js resolveEventId): the only id a browser holds.
    assert.deepStrictEqual(meta.at(-1), { eventID: 'purchase.ORD-1' }, 'Meta deduplicates on (event_name, event_id)');
    assert.deepStrictEqual(tiktok.at(-1), { event_id: 'purchase.ORD-1' }, 'and TikTok on event_id');
  });

  test('a trial checkout fires trial_start with value 0, never a purchase', async (t) => {
    t.after(clearPage);

    const { tracked } = await trackOnce(purchaseState({ hasFreeTrial: true }));

    assert.deepStrictEqual(tracked.map(([provider]) => provider), pixelsOf((row) => row.dedupesOnEventId), 'a trial reaches only the providers that dedupe on the event id: the webhook owns the rest');
    assert.deepStrictEqual(pixelsOf((row) => row.dedupesOnEventId), ['fbq', 'ttq']);

    const [meta, tiktok] = tracked;

    assert.strictEqual(meta[2], 'StartTrial', 'Meta\'s own event for the start of a free trial');
    assert.strictEqual(meta[3].value, 0, 'a trial charges nothing, whatever amount the confirmation URL carried');
    assert.strictEqual(meta[3].currency, 'USD');
    assert.deepStrictEqual(meta.at(-1), { eventID: 'trial_start.ORD-1' }, 'and the id the webhook now derives the same way');

    assert.strictEqual(tiktok[1], 'StartTrial');
    assert.strictEqual(tiktok[2].value, 0);
    assert.deepStrictEqual(tiktok.at(-1), { event_id: 'trial_start.ORD-1' });
  });

  test('a trial never sends a Purchase to any platform', async (t) => {
    t.after(clearPage);

    // The state's `amount: 19` is DEFENSIVE, not what a live trial arrives with:
    // the intent route already puts `amount=0` on a trial's confirmation URL. The
    // fixture proves the pixel's own guard, not the URL's.
    const { tracked } = await trackOnce(purchaseState({ hasFreeTrial: true }));

    const names = JSON.stringify(tracked);

    assert.strictEqual(names.includes('Purchase'), false, `a $0 trial must book no purchase anywhere: ${names}`);
    assert.strictEqual(names.includes('19'), false, 'nor the plan price nobody was charged');
  });

  test('a trial confirmation on a brand with no analytics section tracks without throwing', async (t) => {
    t.after(clearPage);

    // The bake carries the provider rows for every brand, so the trial's recipients resolve with nothing configured
    const { tracked } = await trackOnce(purchaseState({ hasFreeTrial: true }), { brand: { id: 'acme' } });

    assert.deepStrictEqual(tracked.map(([provider]) => provider), pixelsOf((row) => row.dedupesOnEventId));
  });

  test('a one-time buy is not a subscription, whatever frequency string it carries', async (t) => {
    t.after(clearPage);

    // Checkout sends `frequency=once` for a one-time purchase, so a truthiness
    // read (`state.frequency ? 'subscription' : 'one-time'`) would call every
    // one of them a subscription.
    const { tracked } = await trackOnce(purchaseState({ frequency: 'once' }));

    const [, meta] = tracked;
    assert.strictEqual(meta[3].content_type, 'product', 'the item still rides as a product');

    const { tracked: subscription } = await trackOnce(purchaseState({ frequency: 'monthly' }));
    assert.ok(subscription.length, 'a subscription purchase still fires');
  });

  test('the classifier reads the product, never the frequency string', async () => {
    const { buildItems } = await loadModule(TRACKING_ENTRY);

    assert.strictEqual(buildItems(purchaseState({ frequency: 'once' }))[0].item_category, 'one-time', 'frequency=once is a one-time purchase');
    assert.strictEqual(buildItems(purchaseState({ frequency: 'monthly' }))[0].item_category, 'subscription', 'a real billing cadence is a subscription');
    assert.strictEqual(buildItems(purchaseState({ frequency: '' }))[0].item_category, 'one-time', 'and no frequency at all is not a subscription either');
  });

  test('a one-time purchase reports itself as one to every platform', async () => {
    const { buildItems } = await loadModule(TRACKING_ENTRY);

    // A one-time buy can arrive as `frequency=annually` (a cadence checkout
    // resolved for a product that has none). The redirect carries what was
    // bought, so even that URL is classified by the TYPE, and the cadence beside
    // it decides nothing.
    const [stale] = buildItems(purchaseState({
      productId: 'launch-kit',
      productName: 'Starter Library',
      amount: 49.99,
      type: 'one-time',
      frequency: 'annually',
    }));

    assert.strictEqual(stale.item_category, 'one-time', 'the conversion is categorized by what was bought, not by the cadence beside it');
    assert.strictEqual(stale.item_variant, 'once', 'and a stale link never reports a cadence on a one-time buy');
    assert.strictEqual(stale.price, 49.99, 'at the price the card was charged');

    // And checkout now sends the word a one-time buy actually bills on, so a
    // freshly minted link names no cadence the buyer will never be billed on.
    const [item] = buildItems(purchaseState({
      productId: 'launch-kit',
      productName: 'Starter Library',
      amount: 49.99,
      type: 'one-time',
      frequency: 'once',
    }));

    assert.strictEqual(item.item_category, 'one-time', 'still a one-time purchase');
    assert.strictEqual(item.item_variant, 'once', 'and its variant is the one-time word, not a cadence');
  });

  test('the page really calls the tracker, outside any comment', () => {
    const source = fs.readFileSync(path.join(CONFIRMATION, 'index.js'), 'utf8');

    // Comments blanked, line structure intact: a call that only exists inside a
    // comment is exactly the bug this pins.
    const code = source
      .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
      .replace(/(^|[^:])\/\/.*$/gm, (match, before) => before + ' '.repeat(match.length - before.length));

    assert.match(code, /trackPurchaseIfNeeded\(state\)/, 'the confirmation page calls the purchase tracker in live code');
  });
});
