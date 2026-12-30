/**
 * The billing card's ACTION GATING (the account page's `sections/billing.js`):
 * the `billing.buttons.*` flags `buildBillingState()` hands the bindings. Only a
 * live paid subscription scheduled to end may offer the uncancel button. Beside
 * them, the DETAILS row (`billing.details.*`): all three slots (price, cadence,
 * date) render in every paid state, and a value the subscription never recorded
 * shows the muted placeholder.
 *
 * The REAL section runs in a page, and every account is a real `User` from
 * @omega.js/account, so "cancelling" means what it means live.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');
const { billingPage, billingStates, paymentConfig, paidAccount, FREE_ACCOUNT } = require('../../../lib/billing-page.js');

const HOUR_FROM_NOW = Math.floor(Date.now() / 1000) + 3600;
const TERM_END = Math.floor(Date.now() / 1000) + (86400 * 20);
const ENDED_AT = Math.floor(Date.now() / 1000) - 86400;

/** The date exactly as the section formats it, in the page's own language. */
function shown(timestampUNIX) {
  return new Date(timestampUNIX * 1000).toLocaleDateString('en-US');
}

// The three slots of the details row, as the bindings receive them: a known
// value at full ink, an unknown one carrying the placeholder's own class.
const INK = 'omega-billing-detail';
const MUTED = 'omega-billing-detail omega-billing-detail--unknown';

/** The details state for one row, spelled out slot by slot. */
function row({ dateLabel, date, amount, cadence }) {
  return {
    visible: true,
    dateLabel: dateLabel,
    date: date || 'Unknown',
    dateClass: date ? INK : MUTED,
    amount: amount || 'Unknown',
    amountClass: amount ? INK : MUTED,
    cadence: cadence || 'Unknown',
    cadenceClass: cadence ? INK : MUTED,
  };
}

/** The card of `account` at a brand that sells in euros, once it is drawn. */
async function inEuros(account) {
  const payment = { ...paymentConfig(), currency: 'EUR' };

  return (await billingPage(account, { payment, config: { payment } })).flow();
}

describe('billing-actions', () => {
  test('billing buttons: only a live subscription scheduled to end offers undo', async () => {
    const cases = [
      {
        // Change is NOT offered here: the backend refuses a switch under a
        // scheduled cancellation (`cancellation-pending`), because the
        // providers swap the price and leave the schedule standing. Undo
        // cancellation is the honest button.
        what: 'a cancelling subscription',
        account: paidAccount({ status: 'active', cancellation: { pending: true, date: { timestampUNIX: HOUR_FROM_NOW } } }),
        buttons: { upgrade: false, change: false, manage: true, cancel: false, uncancel: true },
      },
      {
        what: 'a plain active subscription',
        account: paidAccount({ status: 'active' }),
        buttons: { upgrade: false, change: true, manage: true, cancel: true, uncancel: false },
      },
      {
        what: 'a free account',
        account: FREE_ACCOUNT,
        buttons: { upgrade: true, change: false, manage: false, cancel: false, uncancel: false },
      },
      {
        what: 'an ended subscription',
        account: paidAccount({ status: 'cancelled', cancellation: { pending: false } }),
        buttons: { upgrade: true, change: false, manage: false, cancel: false, uncancel: false },
      },
      {
        what: 'a suspended subscription',
        account: paidAccount({ status: 'suspended' }),
        buttons: { upgrade: false, change: false, manage: true, cancel: true, uncancel: false },
      },
      {
        // BOTH gates read the raw cancellation.pending flag, not the User's
        // `cancelling` getter (`pending && !trialing`): a trialing subscription
        // CAN carry a scheduled cancellation (the provider's own portal schedules
        // one), and the derived flag would offer neither Change nor Undo.
        what: 'a trial with a cancellation requested',
        account: paidAccount({
          status: 'active',
          trial: { claimed: true, expires: { timestampUNIX: HOUR_FROM_NOW } },
          cancellation: { pending: true, date: { timestampUNIX: HOUR_FROM_NOW } },
        }),
        buttons: { upgrade: false, change: false, manage: true, cancel: true, uncancel: true },
      },
      {
        what: 'a cancellation pending on a plan no payment service knows',
        account: paidAccount({ status: 'active', payment: {}, cancellation: { pending: true, date: { timestampUNIX: HOUR_FROM_NOW } } }),
        buttons: { upgrade: false, change: false, manage: false, cancel: false, uncancel: false },
      },
    ];

    const states = await billingStates(cases.map(({ account }) => account));

    cases.forEach(({ what, buttons }, index) => assert.deepStrictEqual(states[index].buttons, buttons, what));
  });

  test('billing buttons: a paid plan given by hand has no "Cancel subscription", "Manage billing" or "Change plan", since no payment service knows it', async () => {
    const { call } = await billingPage(paidAccount({ status: 'active', payment: { frequency: 'monthly', unitAmount: 1000, currency: 'USD' } }));

    const offered = await call((loaded, ids) => ids.filter((id) => document.getElementById(id).checkVisibility()), ['cancel-subscription-trigger-btn', 'manage-billing-btn', 'change-plan-btn']);
    assert.deepStrictEqual(offered, []);
  });

  test('billing details: every paid state shows all three slots: price, cadence, honest date', async () => {
    const cases = [
      {
        // A cancelled account's card says the subscription has ended, with its
        // price, cadence and date: the one screen that owes you "ended when?".
        what: 'an ended subscription says when it ended',
        account: paidAccount({ status: 'cancelled', cancellation: { pending: false, date: { timestampUNIX: ENDED_AT } } }),
        details: row({ dateLabel: 'Ended', date: shown(ENDED_AT), amount: '$10.00', cadence: 'Monthly' }),
      },
      {
        what: 'a scheduled cancellation says how long access lasts',
        account: paidAccount({ status: 'active', expires: { timestampUNIX: TERM_END }, cancellation: { pending: true, date: { timestampUNIX: TERM_END } } }),
        details: row({ dateLabel: 'Access until', date: shown(TERM_END), amount: '$10.00', cadence: 'Monthly' }),
      },
      {
        what: 'a live subscription renews',
        account: paidAccount({ status: 'active', expires: { timestampUNIX: TERM_END } }),
        details: row({ dateLabel: 'Renews', date: shown(TERM_END), amount: '$10.00', cadence: 'Monthly' }),
      },
      {
        // Nothing is scheduled while the payment is failing, so no date is
        // CLAIMED, but the slot still renders, named and placeheld, because a
        // row that silently loses a third of itself reads as broken.
        what: 'a suspended subscription names the date slot without claiming a date',
        account: paidAccount({ status: 'suspended', expires: { timestampUNIX: TERM_END } }),
        details: row({ dateLabel: 'Next billing', date: '', amount: '$10.00', cadence: 'Monthly' }),
      },
      {
        what: 'an ended subscription with no date on record keeps the slot, placeheld',
        account: paidAccount({ status: 'cancelled', expires: {}, cancellation: { pending: false } }),
        details: row({ dateLabel: 'Ended', date: '', amount: '$10.00', cadence: 'Monthly' }),
      },
      {
        what: 'a subscription with no recorded price places the amount, never prints undefined',
        account: paidAccount({ status: 'active', expires: { timestampUNIX: TERM_END }, payment: { provider: 'stripe' } }),
        details: row({ dateLabel: 'Renews', date: shown(TERM_END), amount: '', cadence: '' }),
      },
      {
        what: 'a price with no recorded cadence places the cadence alone',
        account: paidAccount({ status: 'active', expires: { timestampUNIX: TERM_END }, payment: { unitAmount: 1000, currency: 'USD', provider: 'stripe' } }),
        details: row({ dateLabel: 'Renews', date: shown(TERM_END), amount: '$10.00', cadence: '' }),
      },
      {
        what: 'somebody on an older price sees what they pay, never the plan\'s price of today',
        account: paidAccount({ status: 'active', expires: { timestampUNIX: TERM_END }, payment: { frequency: 'monthly', unitAmount: 799, currency: 'USD', provider: 'stripe' } }),
        details: row({ dateLabel: 'Renews', date: shown(TERM_END), amount: '$7.99', cadence: 'Monthly' }),
      },
      {
        // The QA persona _test-journey-flows-cancel: a live subscription whose
        // doc carries neither price nor frequency. Both unknown slots still
        // render, never one date beside a blank half-row.
        what: 'the hollow persona places BOTH unknown slots and still dates the renewal',
        account: paidAccount({ status: 'active', expires: { timestampUNIX: TERM_END }, payment: { unitAmount: 0, frequency: null, provider: 'test' } }),
        details: row({ dateLabel: 'Renews', date: shown(TERM_END), amount: '', cadence: '' }),
      },
      {
        // Free accounts are unchanged: the whole row stays hidden, so what the
        // slots would have said never reaches a screen.
        what: 'a free account has no billing details at all',
        account: FREE_ACCOUNT,
        details: { ...row({ dateLabel: 'Next billing', date: '', amount: '', cadence: '' }), visible: false },
      },
    ];

    const states = await billingStates(cases.map(({ account }) => account));

    // The row spells every slot out, so nothing a subscription failed to record
    // reaches the user as a language-level accident (`undefined`, `NaN`).
    cases.forEach(({ what, details }, index) => assert.deepStrictEqual(states[index].details, details, what));
  });

  test('billing details: a plan cancelled with time left whose payment failed since names no last day, and promises no access until one', async () => {
    const [{ details, alerts }] = await billingStates([
      paidAccount({ status: 'suspended', expires: { timestampUNIX: TERM_END }, cancellation: { pending: true, date: { timestampUNIX: TERM_END } } }),
    ]);

    assert.strictEqual(details.date, 'Unknown');
    assert.notStrictEqual(details.dateLabel, 'Access until');
    assert.strictEqual(alerts.cancelling, false, 'nor does the line of a cancelled plan stand there');
  });

  test('an applied discount is announced on the card, in words', async () => {
    // Accepting the save offer applies a real discount at the provider, and the
    // card must say so: a customer sees what they have just been given. Both
    // halves are TEXT: what comes off, and which bills it comes off, in the
    // cadence the subscription is billed at.
    const cases = [
      {
        what: 'a percentage off the next cycle',
        account: paidAccount({ status: 'active', discount: { valid: true, code: 'WINBACK50', percent: 50, duration: 'once' } }),
        discount: { show: true, label: '50% off', when: 'Applied to your next month' },
      },
      {
        what: 'a flat amount reads in the brand currency',
        account: paidAccount({ status: 'active', discount: { valid: true, code: 'WINBACK10OFF', unitAmount: 1000, duration: 'once' } }),
        discount: { show: true, label: '$10.00 off', when: 'Applied to your next month' },
      },
      {
        what: 'an annual subscription is told about its next YEAR',
        account: paidAccount({ status: 'active', payment: { frequency: 'annually', unitAmount: 10000, currency: 'USD', provider: 'stripe' }, discount: { valid: true, code: 'WINBACK50', percent: 50, duration: 'once' } }),
        discount: { show: true, label: '50% off', when: 'Applied to your next year' },
      },
      {
        what: 'a permanent cut never promises a single cycle',
        account: paidAccount({ status: 'active', discount: { valid: true, code: 'WINBACK50', percent: 50, duration: 'forever' } }),
        discount: { show: true, label: '50% off', when: 'Applied to every bill for as long as you stay' },
      },
      {
        what: 'a subscription with no discount announces nothing',
        account: paidAccount({ status: 'active' }),
        discount: { show: false, label: '', when: '' },
      },
      {
        // The shape is a discount-codes VALIDATE result, so a discount that did
        // not validate is not a saving: it is a refusal, and the card says
        // nothing rather than promising a number nobody honours.
        what: 'an invalid discount is no discount',
        account: paidAccount({ status: 'active', discount: { valid: false, code: 'EXPIRED', percent: 50, duration: 'once' } }),
        discount: { show: false, label: '', when: '' },
      },
    ];

    const states = await billingStates(cases.map(({ account }) => account));

    cases.forEach(({ what, discount }, index) => assert.deepStrictEqual(states[index].discount, discount, what));
  });

  test('a brand in euros shows what the plan costs, and what comes off it, in euros', async () => {
    const account = paidAccount({
      payment: { frequency: 'monthly', unitAmount: 1000, currency: 'EUR', provider: 'stripe', resourceId: 'sub_live_premium' },
      discount: { valid: true, code: 'WINBACK10OFF', unitAmount: 1000, duration: 'once' },
    });
    const { state } = await inEuros(account);

    assert.deepStrictEqual([state.details.amount, state.discount.label], ['€10.00', '€10.00 off']);
  });

  test('a brand in euros shows somebody on a dollar plan their dollars, and offers them no change of plan', async () => {
    const { state } = await inEuros(paidAccount({ payment: { frequency: 'monthly', unitAmount: 999, currency: 'USD', provider: 'stripe', resourceId: 'sub_live_premium' } }));

    assert.strictEqual(state.details.amount, '$9.99');
    assert.deepStrictEqual([state.buttons.change, state.buttons.cancel], [false, true]);
  });
});
