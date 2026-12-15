/**
 * The billing card's ACTIONS survive blocked analytics.
 *
 * An ad blocker keeps `gtag`, `fbq` and `ttq` from ever being defined, and
 * `trackBilling()` counts BEFORE the work, so an unguarded call would leave the
 * button the customer pressed doing nothing. Pinned both directions.
 *
 * The REAL section and analytics run in a page, over a visitor who consented to
 * everything. The providers' scripts are the one stand-in, each a cloud service's.
 */
const assert = require('node:assert/strict');
const { describe, test, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const path = require('node:path');
const { billingPage, paidAccount, MONTH_FROM_NOW } = require('../../../lib/billing-page.js');

const PIXELS = path.join(__dirname, '..', '..', '..', 'lib', 'page', 'pixels.js');
const UNCANCEL = 'POST /omega/payments/uncancel';
const PORTAL = 'POST /omega/payments/portal';
const PORTAL_SESSION = 'https://portal.example/session';

/**
 * The tab of a live subscription that is scheduled to end, the state that offers
 * undo, with these providers' scripts loaded and the rest blocked.
 */
async function wireBilling(providers) {
  const page = await billingPage(paidAccount({ cancellation: { pending: true, date: { timestampUNIX: MONTH_FROM_NOW } } }), {
    modules: { pixels: PIXELS },
    routes: {
      [UNCANCEL]: { json: {} },
      [PORTAL]: { json: { url: PORTAL_SESSION } },
      [PORTAL_SESSION]: { body: '' },
      '/pricing': { abort: true },
    },
  });
  await page.call(({ omega, pixels }, names) => {
    omega.storage.set('trackingConsent', { analytics: true, marketing: true, region: 'opt-out', version: 1 });
    pixels.install(names);
  }, providers);

  return { ...page, told: () => page.call(({ pixels }) => pixels.told) };
}

describe('billing-analytics-blocked', () => {
  test('a blocked analytics global never stops a billing action', async (t) => {
    // `gtag` is not a function that fails, it is a name that does not exist. A
    // bare call to it throws a ReferenceError and takes the whole click handler with it.
    const { call, press, requests } = await wireBilling([]);
    assert.deepStrictEqual(await call(() => ['gtag', 'fbq', 'ttq'].filter((name) => name in window)), [], 'no provider loaded');

    // Undo cancellation counts BEFORE it calls the route, so a throw there means the
    // customer's subscription is never actually resumed.
    await press('#uncancel-confirm-btn');
    assert.deepStrictEqual(requests(UNCANCEL).map(({ body }) => body), [{ confirmed: true }], 'the uncancel route is called with the analytics scripts blocked, with the confirmation the backend expects');

    await press('#manage-billing-btn');
    assert.strictEqual(requests(PORTAL).length, 1, 'the billing portal still opens');
    await t.waitFor(() => assert.strictEqual(requests(PORTAL_SESSION).length, 1, 'and the customer is taken to it'), { timeout: SPAWN_TIMEOUT });

    // The plan switcher's own click only counts the intent, so the proof is that it
    // raises nothing at all: an error no call caught fails the case.
    await press('#change-plan-btn');

    await press('#upgrade-plan-btn');
    await t.waitFor(() => assert.strictEqual(requests('/pricing').length, 1, 'the upgrade button still navigates'), { timeout: SPAWN_TIMEOUT });
  });

  test('with the scripts present, every provider the CATALOG maps is counted', async () => {
    // The guard must not become a silent opt-out: an unblocked page still counts
    // the billing action. WHO hears it is the catalog's call, and `user_billing_action`
    // is a GA4-only action bucket by ruling: undoing a cancellation is account
    // bookkeeping, not an ad signal.
    const { press, told } = await wireBilling(['gtag', 'fbq', 'ttq']);

    await press('#uncancel-confirm-btn');

    const calls = await told();
    assert.deepStrictEqual(calls.map(([provider]) => provider), ['gtag'], 'the mapped provider counted the action');

    const [[, kind, name, params]] = calls;
    assert.strictEqual(kind, 'event', 'gtag is called as an event');
    assert.strictEqual(name, 'user_billing_action', 'with the billing action name');
    assert.strictEqual(params.action, 'uncancel_submit', 'and the action that happened');
  });

  test('a half-blocked page counts what it can and still acts', async () => {
    // Blockers are per-provider: one list blocks Meta and leaves Google alone, and a
    // half-loaded TikTok leaves a global with no method on it. Each call has to stand
    // on its own, which a single try/catch around all three would not do.
    const { call, press, told, requests } = await wireBilling(['gtag']);
    await call(() => { window.ttq = {}; });

    await press('#uncancel-confirm-btn');

    assert.deepStrictEqual((await told()).map(([provider]) => provider), ['gtag'], 'the provider that loaded still counts');
    assert.strictEqual(requests(UNCANCEL).length, 1, 'and the action ran');
  });
});
