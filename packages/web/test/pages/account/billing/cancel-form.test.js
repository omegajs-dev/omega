/**
 * What the billing card's cancel form says of the end, and what the card shows after it
 * (the account page's `sections/billing.js`). A paid plan runs to its last day, and a trial ends
 * at once. A suspended plan ends at once when its payment failed, and when it was paused its
 * payment service decides whether the paid time still runs. The record says none of it, so the
 * form promises no more than that. The person ticks a box under those words, so each has its own.
 *
 * The REAL section runs in a page over the real billing markup, under the theme's real
 * Bootstrap. No dialog stands in front of the form here: those are the suites' beside this one.
 */
const assert = require('node:assert/strict');
const { describe, test, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { billingPage, paymentConfig, paidAccount, trialingAccount } = require('../../../lib/billing-page.js');

const TRIGGER = '#cancel-subscription-trigger-btn';
const FORM_ONLY = {
  payment: paymentConfig({ enabled: false }),
  without: ['cancel-trial-warning-modal', 'cancel-winback-modal', 'cancel-retention-modal'],
};

const SUSPENDED = paidAccount({ status: 'suspended' });

const ON_THE_LAST_DAY = /end of (your|the) current billing period/i;
const AT_ONCE = /at once|immediately|right away/i;

/** What the open form says on screen: above the questions, and beside the box the person ticks. */
const says = ({ call }) => call(() => {
  const $lines = [...document.querySelectorAll('#cancel-subscription-accordion p')];

  return {
    above: $lines.filter(($line) => !$line.closest('form') && $line.checkVisibility()).map(($line) => $line.innerText).join('\n'),
    beside: document.querySelector('label[for="cancel-confirm-checkbox"]').innerText,
  };
});

/** Cancel this account's plan in the form. Answers the card and what the person was `told`, once the page has both. */
async function cancelled(t, account, { ended }) {
  const { call, page, press, flow } = await billingPage(account, {
    ...FORM_ONLY, routes: { 'POST /omega/payments/cancel': { json: { success: true, ended } } },
  });
  await press(TRIGGER);
  await page.waitForSelector('#cancel-subscription-form[data-form-state="ready"]', { timeout: SPAWN_TIMEOUT });
  await call(() => {
    document.querySelector('#cancel-reasons-container input').click();
    document.getElementById('cancel-confirm-checkbox').click();
    document.getElementById('cancel-subscription-btn').click();
  });

  return t.waitFor(async () => {
    const { state, told } = await flow();
    assert.deepStrictEqual({ isTold: told.length > 0, canCancel: state.buttons.cancel }, { isTold: true, canCancel: false });
    return { ...state, told };
  }, { timeout: SPAWN_TIMEOUT });
}

describe('billing-cancel-form', () => {
  for (const [what, account, ends, never] of [
    ['a paid plan', paidAccount(), ON_THE_LAST_DAY, AT_ONCE],
    ['a free trial', trialingAccount(), AT_ONCE, ON_THE_LAST_DAY],
  ]) {
    test(`the form says when the cancel of ${what} ends it, above the questions and beside the box`, async () => {
      const page = await billingPage(account, FORM_ONLY);

      await page.press(TRIGGER);

      const { above, beside } = await says(page);
      for (const words of [above, beside]) {
        assert.match(words, ends);
        assert.doesNotMatch(words, never);
      }
    });
  }

  test('the form of a suspended plan says what holds for a failed payment and for a pause, and promises no paused plan its last day, above the questions and beside the box', async () => {
    const page = await billingPage(SUSPENDED, FORM_ONLY);

    await page.press(TRIGGER);

    const { above, beside } = await says(page);
    for (const words of [above, beside]) {
      assert.match(words, /no further payment/i);
      assert.match(words, /at once if a payment failed/i);
      assert.match(words, /if it was paused/i);
      // An end with no condition would be untrue for one of the two
      assert.doesNotMatch(words, /(at once|right away|immediately)(?! if)/i);
      // Some services end a paused plan at once, whatever is paid: it can run on, no more
      assert.match(words, /can (still )?run to the last day/i);
      assert.doesNotMatch(words, /(?<!can (still )?run to the )last day/i);
    }
  });

  test('a suspended plan that is over once it is cancelled leaves the card on the free plan', async (t) => {
    const { plan, description, alerts } = await cancelled(t, SUSPENDED, { ended: true });

    assert.deepStrictEqual(
      { plan: plan.name, isFree: description.free, isSuspended: alerts.suspended, isCancelling: alerts.cancelling },
      { plan: 'Basic', isFree: true, isSuspended: false, isCancelling: false },
    );
  });

  // The record can be behind: the payment service may have ended the plan already
  for (const [what, ended] of [['runs to its last day promises access until then', false], ['was over at the payment service already promises no access until a date', true]]) {
    test(`the cancel of a paid plan that ${what}, in the line the person reads and on the card`, async (t) => {
      const { told, details, alerts } = await cancelled(t, paidAccount(), { ended });

      const promises = { line: told.some((line) => /access until/i.test(line)), card: details.dateLabel === 'Access until', alert: alerts.cancelling };
      assert.deepStrictEqual(promises, { line: !ended, card: !ended, alert: !ended });
    });
  }
});
