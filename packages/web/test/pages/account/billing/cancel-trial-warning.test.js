/**
 * The billing card's TRIAL-CANCEL WARNING (`core/js/pages/dashboard/account/
 * sections/billing.js`). Cancelling a free trial ends access IMMEDIATELY, and the
 * accordion's own copy ("active until the end of your current billing period") is the
 * PAID story, so the customer is told BEFORE the questionnaire. A TRIALING
 * subscription is gated (`billing.cancelWarning.show`); a PAID one is not at all.
 *
 * The REAL section runs in a page over the real billing markup, under the theme's
 * real Bootstrap: its collapse data-api is a delegate on `document` in the CAPTURE
 * phase, AHEAD of every listener on the button itself, which is what the gate beats.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');
const { buildWith, miniData } = require('../../../lib/build.js');
const {
  billingPage, billingStates, paymentConfig, paidAccount, trialingAccount, FREE_ACCOUNT, WEEK_FROM_NOW, MONTH_FROM_NOW,
} = require('../../../lib/billing-page.js');

const TRIGGER = '#cancel-subscription-trigger-btn';

// The trial warning alone on the page: a paid cancel then has no dialog in front
// of it, and goes straight to the questionnaire.
const TRIAL_DIALOG_ONLY = { payment: paymentConfig({ enabled: false }), without: ['cancel-winback-modal', 'cancel-retention-modal'] };

let building = null;
/** The account page as the real build renders it, built once for the cases that read it. */
function builtAccountPage() {
  building ||= buildWith(miniData, {}, 'billing-trial-warning-test').then((pages) => {
    const page = pages.get('/dashboard/account');
    assert.ok(page, 'account page built');
    return page;
  });

  return building;
}

describe('billing-cancel-trial-warning', () => {
  test('the built account page carries the dialog the gate opens', async () => {
    // The gate opens `#cancel-trial-warning-modal` by id, so markup that lost it
    // would leave a dead trial cancel button: the ids the JS reaches for are
    // pinned against the real build.
    const page = await builtAccountPage();

    for (const id of ['cancel-subscription-trigger-btn', 'cancel-trial-warning-modal', 'cancel-trial-continue-btn', 'cancel-trial-keep-btn']) {
      assert.ok(page.includes(`id="${id}"`), `the JS hook survives the markup: ${id}`);
    }

    // The trigger still opens the questionnaire declaratively: that is what the
    // paid flow rides on, and what the trial gate intercepts.
    const triggerAt = page.indexOf('id="cancel-subscription-trigger-btn"');
    const trigger = page.slice(page.lastIndexOf('<button', triggerAt), page.indexOf('>', triggerAt) + 1);
    assert.match(trigger, /data-bs-toggle="collapse"/, 'the paid path stays declarative');
    assert.match(trigger, /data-bs-target="#cancel-subscription-accordion"/, 'and still targets the questionnaire');

    // The dialog states the consequence, and offers the way back out.
    const modalAt = page.indexOf('id="cancel-trial-warning-modal"');
    const modal = page.slice(modalAt, page.indexOf('id="change-plan-modal"'));
    assert.match(modal, /immediately/i, 'the dialog says the trial ends immediately');
    assert.match(modal, /Keep my trial/, 'and offers the way back');
    assert.ok(modal.includes('data-omega-bind="@text billing.cancelWarning.trialEndDate"'), 'the trial end date is bound from the same state the card renders');
  });

  test('the built questionnaire carries both the trial and the paid wording', async () => {
    const page = await builtAccountPage();

    // The questionnaire is everything from the accordion to the dialog that gates it.
    const formAt = page.indexOf('id="cancel-subscription-accordion"');
    const form = page.slice(formAt, page.indexOf('id="cancel-trial-warning-modal"'));
    assert.ok(form.length > 0, 'the questionnaire markup was found');

    // Both variants are rendered, each gated on the one flag.
    assert.match(form, /@show billing\.cancelForm\.trial/, 'the trial copy is shown for a trial cancel');
    assert.match(form, /@hide billing\.cancelForm\.trial/, 'and the paid copy is hidden for one');

    // The trial half says the thing the warning said.
    const trialBlocks = [...form.matchAll(/@show billing\.cancelForm\.trial"[^>]*>([\s\S]*?)<\/(?:p|span)>/g)].map((m) => m[1]);
    assert.ok(trialBlocks.length >= 2, 'both the explanation and the confirmation label have a trial variant');

    for (const block of trialBlocks) {
      assert.match(block, /immediately/i, 'a trial variant states that access ends immediately');
      assert.ok(!/end of (your|the) current billing period/i.test(block), 'and never promises the period out');
    }

    // The paid half is untouched: same sentence, same attestation.
    const paidBlocks = [...form.matchAll(/@hide billing\.cancelForm\.trial"[^>]*>([\s\S]*?)<\/(?:p|span)>/g)].map((m) => m[1]);
    assert.ok(paidBlocks.length >= 2, 'the paid copy keeps both of its halves');

    for (const block of paidBlocks) {
      assert.match(block, /end of (your|the) current billing period/i, 'a paid variant still promises the period out');
    }

    // The attestation is still ONE required checkbox: only its wording varies.
    assert.strictEqual((form.match(/id="cancel-confirm-checkbox"/g) || []).length, 1, 'one confirmation checkbox');
    assert.match(form.slice(form.indexOf('id="cancel-confirm-checkbox"') - 200, form.indexOf('id="cancel-confirm-checkbox"') + 200), /required/, 'still required');
  });

  test('the trial gate opens the warning, and the questionnaire does not move behind it', async () => {
    // Bootstrap's collapse data-api is a CAPTURE-phase delegate on `document`, so
    // stopping the event at the button is too late: only taking `data-bs-toggle`
    // off it holds the questionnaire shut.
    const { press, flow } = await billingPage(trialingAccount());

    assert.deepStrictEqual(await press(TRIGGER), { stopped: true, prevented: true }, 'the click ends at the gate, its default action cancelled');

    const { moves, questionnaireOpen, toggle } = await flow();
    assert.deepStrictEqual(moves, ['show:cancel-trial-warning-modal'], 'the warning is what opened');
    assert.strictEqual(questionnaireOpen, false, 'and the questionnaire never moved');
    assert.strictEqual(toggle, null, 'a gated trigger is not a Bootstrap toggle at all');
  });

  test('confirming proceeds to the questionnaire, and the next click closes it with no second warning', async () => {
    const { press, flow } = await billingPage(trialingAccount());

    await press(TRIGGER);
    await press('#cancel-trial-continue-btn');

    const confirmed = await flow();
    assert.deepStrictEqual(confirmed.moves, ['show:cancel-trial-warning-modal', 'hide:cancel-trial-warning-modal', 'show:cancel-subscription-accordion'], 'confirming closes the warning and opens the questionnaire behind it');
    assert.strictEqual(confirmed.questionnaireOpen, true, 'confirming opened the questionnaire');
    assert.strictEqual(confirmed.expanded, 'true', 'and the trigger reports itself open');

    // With the accordion open, the next click must just CLOSE it, never re-open
    // the dialog: the gate asks whether the thing it guards is already open.
    await press(TRIGGER);

    const closed = await flow();
    assert.strictEqual(closed.questionnaireOpen, false, 'the next click closes it');
    assert.deepStrictEqual(closed.moves.slice(confirmed.moves.length), ['hide:cancel-subscription-accordion'], 'closing never re-opens the warning');

    // Bootstrap tracks `aria-expanded` for the triggers it owns; a gated trigger
    // is not one of them, so the page owes the state itself.
    assert.strictEqual(closed.expanded, 'false', 'and the trigger reports itself closed');
  });

  test('keeping the trial opens no questionnaire', async () => {
    const { press, flow } = await billingPage(trialingAccount());

    await press(TRIGGER);
    await press('#cancel-trial-keep-btn');

    assert.deepStrictEqual((await flow()).moves, ['show:cancel-trial-warning-modal', 'hide:cancel-trial-warning-modal'], 'backing out opens nothing at all: the trial simply stays');
  });

  test('a paid cancel still opens the questionnaire declaratively, never intercepted', async () => {
    // The gate works by taking the declarative toggle OFF a trial's trigger, so
    // the paid trigger keeping it (and Bootstrap alone opening the accordion)
    // is what "unchanged" means here.
    const { press, flow } = await billingPage(paidAccount(), TRIAL_DIALOG_ONLY);

    assert.strictEqual((await press(TRIGGER)).stopped, false, 'the declarative collapse handles it: no gate takes the click');

    const { moves, questionnaireOpen, toggle } = await flow();
    assert.strictEqual(toggle, 'collapse', 'the paid trigger is still a Bootstrap toggle');
    assert.deepStrictEqual(moves, ['show:cancel-subscription-accordion'], 'Bootstrap opened the questionnaire on its own, and no warning dialog with it');
    assert.strictEqual(questionnaireOpen, true);
  });

  test('the gate stops the click in the CAPTURE phase', async () => {
    // A bubble-phase listener on the button would let the click reach whatever sits
    // below it first. This is the one detail the interception depends on.
    const { call, flow } = await billingPage(trialingAccount());

    assert.strictEqual(await call(({ billing }, trigger) => billing.iconHears(trigger), TRIGGER), false, 'the gate takes the click on its way down to the icon');
    assert.deepStrictEqual((await flow()).moves, ['show:cancel-trial-warning-modal'], 'and answers it with the warning');
  });

  test('blocked analytics cannot leave the cancel button doing nothing', async () => {
    // The gate stops the declarative collapse before it opens anything, so if the
    // warning failed to open the customer would be left with a dead button and no
    // way to cancel. An ad blocker never defines `gtag`, `fbq` or `ttq`, and this
    // page has none of them, over a visitor who consented to being counted.
    const { call, press, flow } = await billingPage(trialingAccount());
    const defined = await call(({ omega }) => {
      omega.storage.set('trackingConsent', { analytics: true, marketing: true, region: 'opt-out', version: 1 });
      return ['gtag', 'fbq', 'ttq'].filter((name) => name in window);
    });
    assert.deepStrictEqual(defined, [], 'no provider loaded');

    await press(TRIGGER);

    assert.deepStrictEqual((await flow()).moves, ['show:cancel-trial-warning-modal'], 'the warning opened all the same');
  });

  test('a trial cancel is warned with the date it would run to, a paid cancel is not warned', async () => {
    const [trialing, paid] = await billingStates([trialingAccount(), paidAccount()]);

    assert.strictEqual(trialing.buttons.cancel, true, 'a trialing subscription can still be cancelled');
    assert.strictEqual(trialing.cancelWarning.show, true, 'and it owes the customer a warning first');
    assert.strictEqual(paid.buttons.cancel, true, 'a paid subscription can be cancelled');
    assert.strictEqual(paid.cancelWarning.show, false, 'and is never warned about a trial');

    // "You would keep it until X" is the whole decision: a warning that cannot
    // say when the trial ends is not worth showing a date slot for.
    assert.strictEqual(trialing.cancelWarning.hasTrialEndDate, true, 'the trial end date is known');
    assert.ok(trialing.cancelWarning.trialEndDate, 'and rendered');
    assert.strictEqual(trialing.cancelWarning.trialEndDate, trialing.alerts.trialEndDate, 'and it is the SAME date the billing card already shows: one formatting, one answer');

    // The dialog says "immediately" and then hands the customer a form whose own
    // copy promised access "until the end of your current billing period", with a
    // REQUIRED checkbox attesting to it. One flag decides both, so the form can
    // never contradict the warning that opened it.
    assert.strictEqual(trialing.cancelForm.trial, trialing.cancelWarning.show, 'a trial cancel gets the immediate-end copy, off the SAME answer the warning gate reads: one rule, not two');
    assert.strictEqual(paid.cancelForm.trial, false, 'a paid cancel keeps the period-end copy it always had');
  });

  test('a state that cannot cancel is never gated', async () => {
    // The warning is a gate in FRONT of the cancel button. Where there is no
    // button there is nothing to gate, and a stray warning flag would be a dialog
    // that can never be dismissed by completing the flow.
    const cases = [
      { what: 'a free account', account: FREE_ACCOUNT },
      { what: 'an already-ended subscription', account: paidAccount({ status: 'cancelled', cancellation: { pending: false } }) },
      { what: 'a paid subscription already scheduled to end', account: paidAccount({ cancellation: { pending: true, date: { timestampUNIX: MONTH_FROM_NOW } } }) },
    ];
    const states = await billingStates(cases.map(({ account }) => account));

    cases.forEach(({ what }, index) => {
      assert.strictEqual(states[index].buttons.cancel, false, `${what}: offers no cancel button`);
      assert.strictEqual(states[index].cancelWarning.show, false, `${what}: and no warning gate`);
    });
  });

  test('the gate never disagrees with the button it guards', async () => {
    // A TRIALING subscription carrying a scheduled cancellation still offers the
    // cancel button: the `cancelling` getter is `pending && !trialing`, and the
    // provider's own portal can schedule one. Cancelling from there still
    // ends the trial immediately, so the warning has to ride along with it.
    const [state] = await billingStates([trialingAccount({ cancellation: { pending: true, date: { timestampUNIX: WEEK_FROM_NOW } } })]);

    assert.strictEqual(state.buttons.cancel, true, 'the cancel button is still offered here');
    assert.strictEqual(state.cancelWarning.show, true, 'so the warning is still owed');
  });
});
