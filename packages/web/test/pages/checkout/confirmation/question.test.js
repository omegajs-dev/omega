/**
 * The receipt asks about notifications by itself, once the purchase is confirmed: never while the
 * payment is still being checked, and never for one that no account comes to carry
 * (docs/client/modules.md § Notifications).
 *
 * A case walks from the sign-in to the built receipt as a buyer does, over the real client and the
 * real Firebase SDK (test/lib/auth-site.js). The buyer closes each question.
 */
const assert = require('node:assert/strict');
const { describe, test, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { signedIn } = require('../../../lib/auth-site.js');
const { CONFETTI_ROUTE } = require('../../../lib/checkout-boot.js');

const wait = { timeout: SPAWN_TIMEOUT };

// How long the page waits for the account to carry a purchase, in ms.
const LIMIT = 30000;

const RECEIPT = '/payment/confirmation';
const receiptOf = (purchase) => `${RECEIPT}?${new URLSearchParams({ orderId: 'ORD-CASE-1', ...purchase })}`;
const ONE_TIME = receiptOf({ productId: 'launch-kit', productName: 'Launch Kit', unitAmount: '4900', type: 'one-time', frequency: 'once' });
const SUBSCRIPTION = receiptOf({ productId: 'premium', productName: 'Premium', unitAmount: '9900', type: 'subscription', frequency: 'annually' });

/** The part of the page that says how the purchase stands: `processing`, `confirmed` or `timedOut`. */
const part = (named) => `[data-omega-bind="@show confirmation.verification.${named}"]`;

/** The site with a buyer on the receipt at this address, its order read. */
async function onReceipt(t, at, { brand = { client: {} }, ...options } = {}) {
  const site = await signedIn(t, { brand, worker: true, routes: CONFETTI_ROUTE, at, ...options });
  await site.tab.page.waitForFunction(() => (
    document.querySelector('[data-omega-bind="@text confirmation.order.id"]').textContent.trim() === 'ORD-CASE-1'
  ), wait);
  return site;
}

describe('confirmation-question', () => {
  test('a receipt of a one-time purchase asks once, with no click', async (t) => {
    const { tab } = await onReceipt(t, ONE_TIME);

    await tab.asks([RECEIPT]);
  });

  test('a confirmed receipt asks nobody in a browser that was asked an hour before', async (t) => {
    const { tab } = await onReceipt(t, ONE_TIME, { askedAgo: 60 * 60 * 1000 });
    assert.strictEqual(await tab.shows(part('confirmed')), true);

    assert.deepStrictEqual(await tab.askedSoon(), []);
  });

  test('a receipt of a subscription asks nobody before the account carries it, at a press on a button of it neither, and once after', async (t) => {
    let plan = 'basic';
    const { tab } = await onReceipt(t, SUBSCRIPTION, { account: () => ({ subscription: { product: { id: plan }, status: 'active' } }) });
    // The button leads away: held on the page, so what the press did can be read
    await tab.page.evaluate(() => { document.addEventListener('click', (event) => event.preventDefault()); });
    await tab.press('main .btn[href="/"]');
    assert.deepStrictEqual(await tab.askedSoon(), []);
    assert.strictEqual(await tab.shows(part('processing')), true);

    plan = 'premium';
    assert.strictEqual(await tab.accountChanged(), 'premium');

    await tab.asks([RECEIPT]);
  });

  test('a receipt of a purchase that is not confirmed in time asks nobody', async (t) => {
    const { tab, clock } = await onReceipt(t, SUBSCRIPTION);

    await clock.pause();
    await clock.advance(LIMIT);

    await t.waitFor(async () => assert.strictEqual(await tab.shows(part('timedOut')), true), wait);
    assert.deepStrictEqual(await tab.askedSoon(), []);
  });

  for (const pushNotifications of [{ enabled: false }, false]) {
    test(`with \`pushNotifications: ${JSON.stringify(pushNotifications)}\` a confirmed receipt asks nobody and loads no messaging`, async (t) => {
      const { tab } = await onReceipt(t, ONE_TIME, { brand: { client: { pushNotifications } } });
      assert.strictEqual(await tab.shows(part('confirmed')), true);

      assert.deepStrictEqual(await tab.askedSoon(), []);
      assert.deepStrictEqual(await tab.pushes(), { asked: 0, loaded: false, errors: [] });
    });
  }
});
