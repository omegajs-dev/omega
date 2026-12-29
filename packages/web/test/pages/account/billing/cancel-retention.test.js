/**
 * The cancel flow's fallback dialog, the data-retention warning, and the
 * ORDERING of the three gates that read one cancel click: the save offer first,
 * the trial warning next, the retention warning only when neither will show.
 * Exactly one dialog opens per click.
 *
 * The REAL section runs in a page over the real billing markup, which carries all
 * three dialogs, under the theme's real Bootstrap: the gates exist to beat its
 * collapse data-api.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');
const {
  billingPage, billingStates, paymentConfig, paidAccount, trialingAccount, FREE_ACCOUNT, MONTH_FROM_NOW,
} = require('../../../lib/billing-page.js');

const TRIGGER = '#cancel-subscription-trigger-btn';

// A brand that turned the save offer off: every paid cancel is the fallback dialog's.
const NO_OFFER = { payment: paymentConfig({ enabled: false }) };

// A paid cancel the save offer cannot be made to: no provider details for the
// apply route to reach. Paid, active, cancellable, and never met with silence.
const UNREACHABLE = paidAccount({ payment: { frequency: 'monthly', unitAmount: 1000, currency: 'USD' } });

// Which of the three dialogs the state says is owed. The gates are mutually
// exclusive by construction, so this reads as a list and every assertion below
// spells out the WHOLE list, because a second entry is the stacking bug.
function dialogsOwed(state) {
  return [
    ...(state.winbackOffer.show ? ['winback'] : []),
    ...(state.cancelWarning.show ? ['trial'] : []),
    ...(state.cancelRetention.show ? ['retention'] : []),
  ];
}

describe('billing-cancel-retention', () => {
  test('a paid cancel with a save offer is pitched the offer, and only the offer', async () => {
    const { press, flow } = await billingPage(paidAccount());

    await press(TRIGGER);

    const { state, moves } = await flow();
    assert.deepStrictEqual(dialogsOwed(state), ['winback'], 'the offer outranks both warnings');
    assert.deepStrictEqual(moves, ['show:cancel-winback-modal'], 'and it is the one dialog that opened');
  });

  test('a trial cancel is warned about the trial, and only about the trial', async () => {
    const { press, flow } = await billingPage(trialingAccount());

    await press(TRIGGER);

    const { state, moves } = await flow();
    assert.deepStrictEqual(dialogsOwed(state), ['trial'], 'the trial warning outranks the retention warning');
    assert.deepStrictEqual(moves, ['show:cancel-trial-warning-modal'], 'and it is the one dialog that opened');
  });

  test('a cancel neither of them speaks to gets the retention warning', async () => {
    // The two states that must not walk into the questionnaire in silence: a
    // brand that turned the offer off, and a subscription the apply route cannot reach.
    const disabled = await billingPage(paidAccount(), NO_OFFER);
    const click = await disabled.press(TRIGGER);

    const { state, moves, questionnaireOpen, toggle } = await disabled.flow();
    assert.deepStrictEqual(dialogsOwed(state), ['retention'], 'the fallback is what is owed');
    assert.deepStrictEqual(moves, ['show:cancel-retention-modal'], 'and it is the one dialog that opened');
    assert.deepStrictEqual(click, { stopped: true, prevented: true }, 'the click ends at the gate, its default action cancelled');
    assert.strictEqual(questionnaireOpen, false, 'the questionnaire waits behind it');
    assert.strictEqual(toggle, null, 'a gated trigger is not a Bootstrap toggle at all');

    const unreachable = await billingPage(UNREACHABLE);
    await unreachable.press(TRIGGER);

    const met = await unreachable.flow();
    assert.deepStrictEqual(dialogsOwed(met.state), ['retention'], 'an unreachable subscription is owed it too');
    assert.deepStrictEqual(met.moves, ['show:cancel-retention-modal'], 'and gets exactly the one dialog');
  });

  test('"Cancel anyway" carries on to the questionnaire, and the next click only shuts it', async () => {
    const { press, flow } = await billingPage(paidAccount(), NO_OFFER);

    await press(TRIGGER);
    await press('#cancel-retention-continue-btn');

    const carriedOn = await flow();
    assert.deepStrictEqual(carriedOn.moves, ['show:cancel-retention-modal', 'hide:cancel-retention-modal', 'show:cancel-subscription-accordion'], 'the warning closes behind the answer, and the questionnaire opens');
    assert.strictEqual(carriedOn.questionnaireOpen, true, 'the cancel flow carries on exactly as it did before the dialog existed');

    // The half of a toggle every gate here owes: the gate holds
    // the trigger's clicks for good, so with the questionnaire already open the
    // next click must simply SHUT it. A gate that never asks whether the thing it
    // guards is open re-opens its dialog on the way down instead.
    await press(TRIGGER);

    const shut = await flow();
    assert.strictEqual(shut.questionnaireOpen, false, 'the next click closes it');
    assert.deepStrictEqual(shut.moves.slice(carriedOn.moves.length), ['hide:cancel-subscription-accordion'], 'closing never re-opens the warning');
  });

  test('"Keep my account" cancels nothing', async () => {
    const { press, flow, requests } = await billingPage(paidAccount(), NO_OFFER);

    await press(TRIGGER);
    await press('#cancel-retention-keep-btn');

    const { moves, questionnaireOpen } = await flow();
    assert.deepStrictEqual(requests(), [], 'keeping the account calls no route at all');
    assert.deepStrictEqual(moves, ['show:cancel-retention-modal', 'hide:cancel-retention-modal'], 'the warning closes, and nothing asked the questionnaire to open');
    assert.strictEqual(questionnaireOpen, false, 'the questionnaire never opened');
  });

  test('a page missing the fallback dialog falls back to the questionnaire, never to a dead button', async () => {
    // Same guard the other two carry: the gate works by taking the
    // trigger's declarative toggle away, so a layout that dropped this dialog (a
    // consumer override, a trimmed template) must still be able to cancel.
    const { press, flow } = await billingPage(paidAccount(), { ...NO_OFFER, without: ['cancel-retention-modal'] });

    const { stopped } = await press(TRIGGER);

    const { moves, questionnaireOpen, toggle } = await flow();
    assert.strictEqual(stopped, false, 'no gate takes the click, so the declarative collapse keeps it');
    assert.strictEqual(toggle, 'collapse', 'the trigger stays a Bootstrap toggle');
    assert.deepStrictEqual(moves, ['show:cancel-subscription-accordion'], 'no dialog opened, there is none to open');
    assert.strictEqual(questionnaireOpen, true, 'and the questionnaire opens on the first click');
  });

  test('a state that cannot cancel is never warned about anything', async () => {
    const [free, cancelling] = await billingStates([
      FREE_ACCOUNT,
      paidAccount({ cancellation: { pending: true, date: { timestampUNIX: MONTH_FROM_NOW } } }),
    ]);

    assert.deepStrictEqual(dialogsOwed(free), [], 'a free account has no cancel to warn about');
    assert.deepStrictEqual(dialogsOwed(cancelling), [], 'and neither has one already scheduled to end');
  });
});
