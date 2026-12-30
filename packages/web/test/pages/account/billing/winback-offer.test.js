/**
 * The billing card's WINBACK OFFER: a customer who starts cancelling a PAID
 * subscription is pitched a discount on the next cycle BEFORE the questionnaire.
 * Accepting calls the apply route and ABORTS the cancel; declining continues to
 * the questionnaire; a brand that disabled the offer never sees the step; a TRIAL
 * cancel gets the trial warning instead.
 *
 * The REAL section runs in a page over the real billing markup, under the theme's
 * real Bootstrap, whose collapse data-api the gate exists to beat. The apply route
 * is the one seam: a payment provider answers behind it.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');
const { buildWith, readBuildJson, miniData } = require('../../../lib/build.js');
const {
  billingPage, billingStates, paymentConfig, paidAccount, trialingAccount, refusal, FREE_ACCOUNT, PRODUCTS, MONTH_FROM_NOW,
} = require('../../../lib/billing-page.js');

const TRIGGER = '#cancel-subscription-trigger-btn';
const ACCEPT = '#cancel-winback-accept-btn';
const DECLINE = '#cancel-winback-decline-btn';
const APPLY = 'POST /omega/payments/winback';

/** The default offer as the discount the apply route records and hands back (`libraries/payment/winback.js` toDiscount). */
const APPLIED = { valid: true, code: 'WINBACK50', percent: 50, duration: 'once' };

/** The billing tab, the apply route answering `answer`, or the discount it applied. */
function cancelPage(account, { answer, ...options } = {}) {
  return billingPage(account, {
    ...options,
    routes: { [APPLY]: answer || { json: { success: true, discount: APPLIED } } },
  });
}

// How many times the offer was put in front of the customer.
const pitches = (moves) => moves.filter((move) => move === 'show:cancel-winback-modal').length;

describe('billing-winback-offer', () => {
  test('the built account page carries the dialog the gate opens', async () => {
    // The gate stops the questionnaire and opens `#cancel-winback-modal` by id.
    // If the markup ever loses it, a paid cancel becomes a dead button.
    const pages = await buildWith(miniData, {}, 'billing-winback-test');
    const page = pages.get('/dashboard/account');
    assert.ok(page, 'account page built');

    for (const id of ['cancel-winback-modal', 'cancel-winback-accept-btn', 'cancel-winback-decline-btn']) {
      assert.ok(page.includes(`id="${id}"`), `the JS hook survives the markup: ${id}`);
    }

    // The offer's number is the brand's, so the dialog renders it from state
    // rather than spelling one out in the template.
    const modalAt = page.indexOf('id="cancel-winback-modal"');
    const modal = page.slice(modalAt, page.indexOf('id="cancel-trial-warning-modal"'));
    assert.ok(modal.length > 0, 'the offer dialog sits before the trial warning');
    assert.ok(modal.includes('data-omega-bind="@text billing.winbackOffer.headline"'), 'the offer copy is bound from the same state the gate reads');
    assert.ok(!/\d+% off/.test(modal), 'no discount number is hardcoded in the markup');
  });

  test('the build resolves the offer into the client config', async () => {
    // The 50% default has ONE home (@omega.js/config). The browser must never
    // apply it itself, so the build bakes the resolved offer into the client blob:
    // a brand that configured nothing still ships an explicit answer.
    const pages = await buildWith(
      { ...miniData, payment: { currency: 'USD', products: PRODUCTS } },
      {},
      'billing-winback-config-test',
    );
    const page = pages.get('/dashboard/account');
    assert.ok(page, 'account page built');

    // The config a browser reads is the run's ONE `build.js` snapshot, the file
    // the chrome loads with its first script tag: the page itself carries no
    // config blob, so the resolved offer is read out of the snapshot.
    const payment = readBuildJson(pages).config.payment;
    assert.ok(payment, 'the snapshot carries the payment section at all');
    assert.strictEqual(payment.winback.enabled, true, 'the snapshot carries the resolved offer');
    assert.strictEqual(payment.winback.percent, 50, 'with the framework default baked in');
    assert.ok(!page.includes('"winback"'), 'and the page bakes no second copy of it');
  });

  test('the offer is the first step, and the questionnaire does not move behind it', async () => {
    const { press, flow } = await cancelPage(paidAccount());

    assert.deepStrictEqual(await press(TRIGGER), { stopped: true, prevented: true }, 'the click ends at the gate, its default action cancelled');

    const { moves, questionnaireOpen, toggle } = await flow();
    assert.deepStrictEqual(moves, ['show:cancel-winback-modal'], 'the offer is what opened');
    assert.strictEqual(questionnaireOpen, false, 'and the questionnaire never moved');
    assert.strictEqual(toggle, null, 'a gated trigger is not a Bootstrap toggle at all');
  });

  test('the gate stops the click in the CAPTURE phase', async () => {
    // A bubble-phase listener would let the click reach whatever sits below the
    // button first. The trial warning's gate depends on the same detail.
    const { call, flow } = await cancelPage(paidAccount());

    assert.strictEqual(await call(({ billing }, trigger) => billing.iconHears(trigger), TRIGGER), false, 'the gate takes the click on its way down to the icon');
    assert.deepStrictEqual((await flow()).moves, ['show:cancel-winback-modal'], 'and answers it with the offer');
  });

  test('accepting applies the discount, ABORTS the cancel, and is never pitched a second time', async () => {
    const { press, flow, requests } = await cancelPage(paidAccount());

    assert.strictEqual((await flow()).state.discount.show, false, 'nothing is applied before the offer is taken');

    await press(TRIGGER);
    await press(ACCEPT);

    assert.deepStrictEqual(requests().map(({ method, path, body }) => ({ method, path, body })), [{ method: 'POST', path: '/omega/payments/winback', body: { confirmed: true } }], 'accepting is one call to the apply route, explicitly confirmed');

    const accepted = await flow();
    assert.deepStrictEqual(accepted.moves, ['show:cancel-winback-modal', 'hide:cancel-winback-modal'], 'the dialog closes behind the answer, and nothing asked the questionnaire to open: the cancel is off');
    assert.strictEqual(accepted.questionnaireOpen, false);
    assert.strictEqual(accepted.told.length, 1, 'the customer is told the discount landed');

    // The route answers with the discount it applied, so the card can say what was
    // just earned without waiting for a webhook to land.
    assert.deepStrictEqual(accepted.state.discount, { show: true, label: '50% off', when: 'Applied to your next month' }, 'the saving is on the card, in words');

    // The in-session patch carries the same source the backend persisted, so the
    // gate reads one truth whether the discount arrived by patch or by reload.
    assert.strictEqual(accepted.discount.source, 'winback', 'the patched discount is stamped as the claim');

    // The discount is applied to a live subscription; re-opening the flow must not
    // offer another one, and the backend refuses a second claim anyway. The trigger
    // keeps its gate, and the next cancel click meets the retention warning.
    assert.strictEqual(accepted.toggle, null, 'the trigger stays gated, because a dialog still stands in front of the questionnaire');

    await press(TRIGGER);

    const again = await flow();
    assert.deepStrictEqual(again.moves.slice(accepted.moves.length), ['show:cancel-retention-modal'], 'the next cancel click meets the retention warning, and never the offer');
    assert.strictEqual(again.questionnaireOpen, false, 'the questionnaire waits behind it');
  });

  test('declining continues to the questionnaire, and a fresh attempt is pitched again', async () => {
    const { press, flow, requests } = await cancelPage(paidAccount());

    await press(TRIGGER);
    await press(DECLINE);

    const declined = await flow();
    assert.deepStrictEqual(requests(), [], 'declining calls no route at all');
    assert.deepStrictEqual(declined.moves, ['show:cancel-winback-modal', 'hide:cancel-winback-modal', 'show:cancel-subscription-accordion'], 'the offer closes, and the questionnaire opens behind it');
    assert.strictEqual(declined.questionnaireOpen, true, 'the cancel flow carries on exactly as before');
    assert.strictEqual(declined.state.discount.show, false, 'nothing was applied, so nothing is claimed on screen');

    // Half of a toggle is closing: this click ends the attempt.
    await press(TRIGGER);
    assert.strictEqual((await flow()).questionnaireOpen, false, 'the questionnaire is shut again');

    // A decline answers THIS attempt, never the session: the subscription is
    // still live, the offer still unclaimed.
    await press(TRIGGER);

    const pitchedAgain = await flow();
    assert.strictEqual(pitches(pitchedAgain.moves), 2, 'the offer is re-pitched');
    assert.strictEqual(pitchedAgain.questionnaireOpen, false, 'and the questionnaire waits behind it, exactly as the first time');

    // No click may leave the customer with neither the dialog nor the
    // questionnaire: the second pitch answers the same way the first one does.
    await press(DECLINE);
    assert.strictEqual((await flow()).questionnaireOpen, true, 'declining the second pitch opens the questionnaire again');
  });

  test('the second pitch can be accepted, and the claimed state still leaves a way forward', async () => {
    const { press, flow, requests } = await cancelPage(paidAccount());

    await press(TRIGGER);
    await press(DECLINE);
    await press(TRIGGER);
    await press(TRIGGER);
    await press(ACCEPT);

    assert.strictEqual((await flow()).questionnaireOpen, false, 'accepting the second pitch calls the cancel off');
    assert.strictEqual(requests(APPLY).length, 1, 'and applies the discount once');

    // Past the accepted end the retention warning takes over: the way forward is
    // its "Cancel anyway" button rather than a bare click.
    await press(TRIGGER);

    const claimed = await flow();
    assert.strictEqual(pitches(claimed.moves), 2, 'a CLAIMED offer is never pitched again');
    assert.strictEqual(claimed.moves.at(-1), 'show:cancel-retention-modal', 'the claimed state meets the retention warning instead');
    assert.strictEqual(claimed.questionnaireOpen, false, 'which holds the questionnaire behind it');

    await press('#cancel-retention-continue-btn');
    assert.strictEqual((await flow()).questionnaireOpen, true, 'and carrying on through it still reaches the questionnaire');
  });

  test('a refusal the account cannot answer stays refused across attempts', async () => {
    // `winbackSupported` is the other end of the state: the backend has said this
    // account can never take the offer, so a fresh attempt is not a fresh chance.
    const { press, flow } = await cancelPage(paidAccount(), { answer: refusal('offer-already-claimed', 'You have already claimed this offer') });

    await press(TRIGGER);
    await press(ACCEPT);
    assert.strictEqual((await flow()).questionnaireOpen, true, 'the refusal opens the questionnaire');

    await press(TRIGGER);
    assert.strictEqual((await flow()).questionnaireOpen, false, 'the next click is the toggle-close half, and only shuts it');

    await press(TRIGGER);

    const fresh = await flow();
    assert.strictEqual(pitches(fresh.moves), 1, 'and no later attempt pitches it again');
    assert.strictEqual(fresh.moves.at(-1), 'show:cancel-retention-modal', 'the fresh attempt meets the retention warning instead');
    assert.strictEqual(fresh.questionnaireOpen, false, 'which holds the questionnaire behind it');

    await press('#cancel-retention-continue-btn');
    assert.strictEqual((await flow()).questionnaireOpen, true, 'and the cancel they came to make is still one click away');
  });

  test('a page missing a dialog falls back to the questionnaire, never to a dead button', async () => {
    // The gate works by taking the trigger's declarative toggle away, so the
    // dialog it opens instead had better exist. A layout that dropped one (a
    // consumer override, a trimmed template) must still be able to cancel.
    const { press, flow } = await cancelPage(paidAccount(), { without: ['cancel-winback-modal'] });

    assert.strictEqual((await press(TRIGGER)).stopped, false, 'no gate takes the click, so the declarative collapse keeps it');

    const { moves, questionnaireOpen, toggle } = await flow();
    assert.strictEqual(toggle, 'collapse', 'the trigger stays a Bootstrap toggle');
    assert.deepStrictEqual(moves, ['show:cancel-subscription-accordion'], 'no dialog opened: there is none to open');
    assert.strictEqual(questionnaireOpen, true, 'and the questionnaire opens on the first click');
  });

  test('a brand that disabled the offer never sees the step', async () => {
    // The offer step is off for this brand, and the click it would have taken
    // belongs to the retention warning. So the pin is that NO discount is ever
    // pitched here, not that the click reaches the questionnaire untouched.
    const { press, flow } = await cancelPage(paidAccount(), { payment: paymentConfig({ enabled: false }) });

    assert.strictEqual((await press(TRIGGER)).stopped, true, 'the declarative collapse never gets the click');

    const { state, moves, questionnaireOpen, toggle } = await flow();
    assert.strictEqual(state.winbackOffer.show, false, 'the offer is off the table entirely');
    assert.deepStrictEqual(moves, ['show:cancel-retention-modal'], 'and the retention warning is the one dialog that opened');
    assert.strictEqual(toggle, null, 'a gated trigger is not a Bootstrap toggle at all');
    assert.strictEqual(questionnaireOpen, false, 'and the questionnaire waits behind the dialog');
  });

  test('a trial cancel is warned, never offered a discount', async () => {
    // A trial has paid for nothing, and the trial warning owns that click. Pitching
    // "off your next month" to someone whose access ends today is the wrong
    // sentence, so the two gates are mutually exclusive by state.
    const { press, flow } = await cancelPage(trialingAccount());

    await press(TRIGGER);

    const { state, moves } = await flow();
    assert.deepStrictEqual(moves, ['show:cancel-trial-warning-modal'], 'the trial warning is what opened');
    assert.strictEqual(state.winbackOffer.show, false, 'the offer is not on the table for a trial');
    assert.strictEqual(state.cancelWarning.show, true, 'and the trial warning still shows');
  });

  test('a suspended plan is never pitched the offer: its cancel meets the retention warning, then the form in its own words', async () => {
    // A discount off the next cycle is no help to somebody whose payment does not go through
    const { call, press, flow, requests } = await cancelPage(paidAccount({ status: 'suspended' }));

    await press(TRIGGER);

    const { state, moves } = await flow();
    assert.strictEqual(state.winbackOffer.show, false);
    assert.deepStrictEqual(moves, ['show:cancel-retention-modal']);

    await press('#cancel-retention-continue-btn');

    assert.strictEqual((await flow()).questionnaireOpen, true);
    assert.match(await call(() => document.querySelector('label[for="cancel-confirm-checkbox"]').innerText), /at once|immediately|right away/i);
    assert.deepStrictEqual(requests(), [], 'nothing called the apply route');
  });

  test('the offer names the brand\'s own number and the cycle it applies to', async () => {
    // The headline IS the dialog: short, forward, the whole pitch in one line,
    // and every number in it the brand's own.
    const cases = [
      { account: paidAccount(), headline: 'Take 50% off your next month', what: 'the framework default is 50% off the next cycle' },
      { account: paidAccount(), winback: { percent: 25 }, headline: 'Take 25% off your next month', what: 'the brand\'s own percentage' },
      { account: paidAccount({ payment: { frequency: 'annually', unitAmount: 10000, currency: 'USD', provider: 'stripe', resourceId: 'sub_live_premium' } }), headline: 'Take 50% off your next year', what: 'the cycle word follows the subscription, not the copy' },
      { account: paidAccount(), winback: { unitAmount: 1000 }, headline: 'Take $10.00 off your next month', what: 'an amount offer reads in the brand currency' },
      { account: paidAccount(), winback: { duration: 'forever' }, headline: 'Take 50% off for as long as you stay', what: 'a permanent cut does not promise one cycle' },
    ];
    const { call } = await cancelPage(cases[0].account);

    const shown = await call(async ({ billing }, loads) => {
      const headlines = [];
      for (const { account, payment } of loads) {
        await billing.loadAccount(account, payment);
        headlines.push(document.getElementById('cancel-winback-title').textContent);
      }
      return headlines;
    }, cases.map(({ account, winback }) => ({ account, payment: paymentConfig(winback) })));

    cases.forEach(({ headline, what }, index) => assert.strictEqual(shown[index], headline, what));
  });

  test('at a brand that sells in euros, somebody on a dollar plan is never pitched a flat sum of euros, and is pitched a percentage', async () => {
    const pitched = async (offer) => {
      const payment = { ...paymentConfig(offer), currency: 'EUR' };
      const { state } = await (await billingPage(paidAccount(), { payment, config: { payment } })).flow();
      return state.winbackOffer.show;
    };

    assert.strictEqual(await pitched({ unitAmount: 1000 }), false);
    assert.strictEqual(await pitched({ percent: 25 }), true);
  });

  test('a persisted winback claim suppresses the pitch, a checkout code does not', async () => {
    // The backend stamps its applied discount `source: 'winback'`, so a claimant
    // who reloads is never re-pitched. The SOURCE is the signal, not the node: a
    // checkout code rides the same `subscription.discount` shape, and holding one
    // must never cost a customer the save offer.
    const { press, flow } = await cancelPage(paidAccount({
      discount: { valid: true, code: 'WINBACK50', percent: 50, duration: 'once', source: 'winback' },
    }));
    await press(TRIGGER);

    const claimed = await flow();
    assert.strictEqual(claimed.state.winbackOffer.show, false, 'a persisted claim never re-pitches');
    assert.strictEqual(claimed.state.discount.show, true, 'the discount it earned still shows on the card');
    assert.deepStrictEqual(claimed.moves, ['show:cancel-retention-modal'], 'and the cancel meets the retention warning, never a second pitch');
    assert.strictEqual(claimed.questionnaireOpen, false, 'with the questionnaire behind it');

    const [checkout] = await billingStates([paidAccount({
      discount: { valid: true, code: 'WELCOME15', percent: 15, duration: 'once', source: 'checkout' },
    })]);

    assert.strictEqual(checkout.winbackOffer.show, true, 'a checkout code leaves the offer open');
  });

  test('a subscription with no provider payment details is never pitched the offer', async () => {
    // An admin-granted plan or an imported record lacks `payment.provider` or
    // `payment.resourceId`, so the apply route can only refuse: a dialog whose only
    // button 400s is no offer. The cancel route refuses it the same way.
    const cases = [
      { what: 'no provider details at all', payment: { frequency: 'monthly', unitAmount: 1000, currency: 'USD' } },
      { what: 'a provider but no resource', payment: { frequency: 'monthly', unitAmount: 1000, currency: 'USD', provider: 'stripe' } },
      { what: 'a resource but no provider', payment: { frequency: 'monthly', unitAmount: 1000, currency: 'USD', resourceId: 'sub_live_premium' } },
    ];
    const states = await billingStates(cases.map(({ payment }) => paidAccount({ payment })));

    cases.forEach(({ what }, index) => {
      assert.strictEqual(states[index].winbackOffer.show, false, `${what}: no offer`);
      assert.strictEqual(states[index].buttons.cancel, false, `${what}: no cancel button`);
      assert.strictEqual(states[index].cancelRetention.show, false, `${what}: and no warning in front of one`);
    });
  });

  test('a refusal the account cannot answer retires the offer and lets the cancel through', async () => {
    // The BACKEND answers whether this account can take the offer, and a refusal must
    // never leave the customer in a dialog with no way to cancel. The route names
    // EVERY refusal, and all but the unconfirmed request are dead ends for this account.
    const deadEnds = [
      { code: 'not-supported-by-provider', message: 'Your payment provider cannot apply this offer.' },
      { code: 'offer-not-claimable', message: 'This offer is not available on your subscription.' },
      { code: 'offer-already-claimed', message: 'You have already claimed this offer' },
      { code: 'offer-disabled', message: 'This offer is not available' },
      { code: 'no-active-subscription', message: 'No active paid subscription found' },
      { code: 'trial-not-eligible', message: 'This offer is not available on a free trial' },
      { code: 'cancellation-pending', message: 'Your subscription is already scheduled to cancel' },
      { code: 'missing-payment-details', message: 'Subscription payment details not found' },
      { code: 'unknown-provider', message: 'Unknown provider: not-a-provider' },
    ];

    for (const { code, message } of deadEnds) {
      const { press, flow } = await cancelPage(paidAccount(), { answer: refusal(code, message) });

      await press(TRIGGER);
      await press(ACCEPT);

      const { state, moves, questionnaireOpen, told } = await flow();
      assert.strictEqual(state.winbackOffer.show, false, `${code}: the offer is retired for the session`);
      assert.ok(moves.includes('hide:cancel-winback-modal'), `${code}: the dialog closes`);
      assert.strictEqual(questionnaireOpen, true, `${code}: and the questionnaire opens, so the cancel can still be made`);
      assert.deepStrictEqual(told, [message], `${code}: the backend's own refusal is what the customer reads`);
    }
  });

  test('a failed apply, or a refusal a retry CAN fix, leaves the offer on screen to try again', async () => {
    // Being coded is not being a dead end. `confirmation-required` says the
    // request went out without its confirmation (the same button sending it
    // again is exactly the fix), so it must never retire the offer the way an
    // account-state refusal does, and neither does an outage with no code at all.
    const cases = [
      { what: 'an outage', message: 'We could not apply your discount right now. Please try again shortly.', answer: (message) => ({ status: 500, json: { message } }) },
      { what: 'an unconfirmed request', message: 'Accepting the offer must be confirmed', answer: (message) => refusal('confirmation-required', message) },
    ];

    for (const { what, message, answer } of cases) {
      const { press, flow } = await cancelPage(paidAccount(), { answer: answer(message) });

      await press(TRIGGER);
      await press(ACCEPT);

      const { state, moves, questionnaireOpen, told } = await flow();
      assert.deepStrictEqual(moves, ['show:cancel-winback-modal'], `${what}: the dialog stays up`);
      assert.strictEqual(state.winbackOffer.show, true, `${what}: the offer is still on the table`);
      assert.strictEqual(questionnaireOpen, false, `${what}: a failure is never read as a decline`);
      assert.deepStrictEqual(told, [message], `${what}: the customer reads why`);
    }
  });

  test('a state that cannot cancel is never offered anything', async () => {
    const cases = [
      { what: 'a free account', account: FREE_ACCOUNT },
      { what: 'an already-ended subscription', account: paidAccount({ status: 'cancelled', cancellation: { pending: false } }) },
      { what: 'a subscription already scheduled to end', account: paidAccount({ cancellation: { pending: true, date: { timestampUNIX: MONTH_FROM_NOW } } }) },
    ];
    const states = await billingStates(cases.map(({ account }) => account));

    cases.forEach(({ what }, index) => {
      assert.strictEqual(states[index].buttons.cancel, false, `${what}: offers no cancel button`);
      assert.strictEqual(states[index].winbackOffer.show, false, `${what}: and no offer in front of it`);
    });
  });
});
