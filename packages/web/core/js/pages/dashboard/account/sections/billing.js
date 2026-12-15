/**
 * Billing Section JavaScript
 */

// Libraries
import { FormManager } from '@omega.js/client/modules/form-manager.js';
import omega from '@omega.js/web/runtime';
import { createLogger } from '__main_assets__/js/libs/logger.js';
import initializeTooltips from '__main_assets__/js/libs/initialize-tooltips.js';
import { event } from '__main_assets__/js/libs/analytics.js';
import { FREQUENCIES, getAvailableFrequencies } from '../../../payment/checkout/modules/state.js';
import { resolveFeatures, nextReset } from '@omega.js/client/modules/features.js';

const logger = createLogger('account:billing');

let paymentConfig = null;
let cancelFormManager = null;
let currentAccount = null;

// Whether the account's provider can do these at all is the BACKEND's answer
// (the capability gate): we attempt the route and branch on the code that comes
// back, never on a provider map here. A refusal retires the button for the
// session — the billing portal is the path that works for that provider.
let uncancelSupported = true;
let planSwitchSupported = true;
let winbackSupported = true;

// The save offer is pitched per CANCEL ATTEMPT, never once per session: a customer
// who declined and came back to cancel is pitched again. Only two things end it:
// the offer was CLAIMED (the backend refuses a second claim), or the backend
// refused it in a way no retry fixes (`winbackSupported`).
let winbackClaimed = false;

// Cancellation reasons (will be shuffled on each render)
const CANCEL_REASONS = [
  'Too expensive',
  'Not using it enough',
  'Missing features I need',
  'Found a better alternative',
  'Technical issues or bugs',
  'Just testing or temporary need',
  'Other',
];

// Status display configuration (classy status pill: dot + label, never color alone)
const STATUS_CONFIG = {
  free:       { label: 'Free',      badgeClass: 'omega-status',                       dotClass: 'omega-dot omega-dot--muted' },
  active:     { label: 'Active',    badgeClass: 'omega-status omega-status--ok',     dotClass: 'omega-dot omega-dot--ok' },
  trialing:   { label: 'Active',    badgeClass: 'omega-status omega-status--ok',     dotClass: 'omega-dot omega-dot--ok' },
  cancelling: { label: 'Active',    badgeClass: 'omega-status omega-status--ok',     dotClass: 'omega-dot omega-dot--ok' },
  suspended:  { label: 'Suspended', badgeClass: 'omega-status omega-status--danger', dotClass: 'omega-dot omega-dot--danger' },
  cancelled:  { label: 'Cancelled', badgeClass: 'omega-status',                       dotClass: 'omega-dot omega-dot--muted' },
};

const FREQUENCY_LABELS = { daily: 'day', weekly: 'week', monthly: 'month', annually: 'year' };

// The cadence toggle's segment copy — the same wording the pricing page's
// billing toggle uses, for the same catalog frequencies.
const CADENCE_LABELS = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', annually: 'Annually' };

// The details row's slots always render, so a value the subscription never
// recorded shows this word in the muted ink, never a gap or `undefined`. Both
// class names are spelled out in FULL, never composed: the purge pass deletes a
// class it only ever sees assembled at runtime.
const UNKNOWN_DETAIL = 'Unknown';
const DETAIL_CLASS = 'omega-billing-detail';
const UNKNOWN_DETAIL_CLASS = 'omega-billing-detail omega-billing-detail--unknown';

// How many bullets a plan option shows in the switcher. The modal is a billing
// ACTION, not the pricing page — "Compare plans" carries the full story.
const HEADLINE_FEATURE_LIMIT = 4;

// The cadence the switcher is currently showing prices at. Set from the
// account's own cadence every time the modal opens, then by the toggle.
let switcherFrequency = null;

// The plan the PRICING page sent us here to switch to (`?product=&frequency=`),
// held from the moment the URL is read until the billing tab is on screen —
// a modal cannot open inside a section that is still `d-none`.
let pendingSwitch = null;

// Initialize billing section
export async function init() {
  setupActionButtons();
  setupTrialCancelWarning();
  setupWinbackOffer();
  setupRetentionWarning();
  setupCancellationForm();
  setupUncancelConfirm();
  setupPlanSwitcher();
}

// Load billing data
export async function loadData(account, sharedPaymentConfig) {
  if (!account.authenticated) {
    return;
  }

  paymentConfig = sharedPaymentConfig;
  currentAccount = account;

  updateUI(account);
  readPlanSwitchRequest();
}

// Called when section is shown
export function onShow() {
  openRequestedPlanSwitch();
}

// ─── UI Update ──────────────────────────────────────────────

// Previewing a billing state is the dev palette's job and only its job (Ian's
// ruling, [#329]): a seeded persona shows this card a real account, so there is
// no synthetic preview path beside it to keep honest.

function updateUI(account) {
  const state = buildBillingState(account);

  omega.bindings.update(state);
  syncCancelTriggerToggle(dialogOwed(state));
  updateUsageInfo(account);
}

// Does a dialog stand in front of the questionnaire right now: the trial warning,
// the save offer or the retention warning? A step only counts if its DIALOG is on
// the page. The gate takes the trigger's toggle away, so a layout that dropped a
// dialog would be left with a cancel button that opens nothing.
function dialogOwed(state) {
  return (state.billing.cancelWarning.show && !!document.getElementById('cancel-trial-warning-modal'))
    || (state.billing.winbackOffer.show && !!document.getElementById('cancel-winback-modal'))
    || (state.billing.cancelRetention.show && !!document.getElementById('cancel-retention-modal'));
}

function buildBillingState(account) {
  const subscription = account.subscription;
  const rawStatus = subscription.status;
  const isPaid = subscription.product?.id !== 'basic' && !!subscription.product?.id;
  const displayName = getDisplayName(subscription);

  // Map raw + resolved state to UI config
  let configKey = 'free';
  if (isPaid) {
    if (rawStatus === 'suspended') configKey = 'suspended';
    else if (rawStatus === 'cancelled') configKey = 'cancelled';
    else if (account.active) configKey = 'active';
  }
  const config = STATUS_CONFIG[configKey] || STATUS_CONFIG.free;

  // Pre-format alert dates
  const cancelTimestamp = subscription.cancellation?.date?.timestampUNIX;
  const cancelDate = formatDate(cancelTimestamp) || 'the end of your billing period';
  const trialEndDate = formatDate(subscription.trial?.expires?.timestampUNIX);

  // Pre-format billing details. EVERY paid state owes the user its price, its
  // cadence and a date line, a cancelled or cancelling one most of all: "when does
  // this end?" IS its question. A piece the subscription does not record shows the
  // placeholder.
  const nextBillingUnix = subscription.expires?.timestampUNIX;
  const amount = subscription.payment?.price;
  const currency = paymentConfig?.currency || 'USD';
  const frequency = subscription.payment?.frequency;
  const amountText = (typeof amount === 'number' && amount > 0) ? formatCurrency(amount, currency) : '';
  const cadenceText = CADENCE_LABELS[frequency] || frequency || '';

  // The date line's LABEL is the claim it makes, so only a renewing subscription
  // may say "renews". A suspended one, with nothing scheduled while a payment is
  // failing, names the slot without claiming a date.
  let dateLabel = 'Next billing';
  let dateValue = '';
  if (configKey === 'cancelled') {
    dateLabel = 'Ended';
    dateValue = formatDate(cancelTimestamp) || formatDate(nextBillingUnix);
  } else if (subscription.cancellation?.pending === true) {
    dateLabel = 'Access until';
    dateValue = formatDate(cancelTimestamp) || formatDate(nextBillingUnix);
  } else if (configKey === 'active') {
    dateLabel = 'Renews';
    dateValue = formatDate(nextBillingUnix);
  }

  // One home for "is cancelling on the table at all" — the button and the trial
  // warning that gates it both read it (#267)
  const canCancel = isPaid && rawStatus !== 'cancelled' && !account.cancelling;

  // And one home for "this cancel would end a TRIAL", read by the warning dialog
  // AND by the questionnaire copy behind it (#267). Two rules would eventually
  // disagree, and a form contradicting the dialog that opened it is the bug the
  // dialog exists to fix.
  const trialCancel = canCancel && account.trialing;

  // The save offer: pitched to a PAID cancel, never a trial, before the
  // questionnaire. Only a subscription the apply route can REACH is offered it: an
  // admin grant or an import carries no provider and no resource, so its only
  // button would fail in front of the cancel the customer came to make.
  const reachable = !!subscription.payment?.provider && !!subscription.payment?.resourceId;

  const offer = paymentConfig?.winback;
  const offerable = canCancel
    && !trialCancel
    && reachable
    && offer?.enabled === true
    && winbackSupported
    && !winbackClaimed
    // A claim persisted on the account ([#325]): the backend stamps the discount
    // it applied with source 'winback', so a past claimant is not re-pitched in
    // a fresh session. Only that source suppresses the pitch — a checkout code's
    // discount rides the same node with its own source and keeps the offer open.
    && subscription.discount?.source !== 'winback';

  // The fallback dialog: a cancel the other two steps have nothing to say to still
  // gets a word before the questionnaire. It reads the other two rather than
  // restating their rules, so exactly one dialog is ever owed, whatever condition
  // either of them gains.
  const retentionCancel = canCancel && !offerable && !trialCancel;

  // The discount riding the subscription right now, in the one shape the payment
  // stack speaks: a discount-codes validate result (`{ valid, percent | amount,
  // duration }`). An invalid one is no discount at all.
  const discount = subscription.discount?.valid === true ? subscription.discount : null;

  return {
    billing: {
      plan: {
        name: displayName,
      },
      status: {
        label: config.label,
        badgeClass: config.badgeClass,
        dotClass: config.dotClass,
      },
      description: {
        free: !isPaid,
        active: account.active,
        suspended: rawStatus === 'suspended',
        cancelled: rawStatus === 'cancelled',
      },
      alerts: {
        suspended: rawStatus === 'suspended',
        cancelling: account.cancelling,
        trialing: account.trialing,
        cancelDate: cancelDate,
        trialEndDate: trialEndDate,
        trialHasEndDate: !!trialEndDate,
      },
      details: {
        visible: isPaid,
        dateLabel: dateLabel,
        date: dateValue || UNKNOWN_DETAIL,
        dateClass: detailClass(dateValue),
        amount: amountText || UNKNOWN_DETAIL,
        amountClass: detailClass(amountText),
        cadence: cadenceText || UNKNOWN_DETAIL,
        cadenceClass: detailClass(cadenceText),
      },
      // Cancelling a TRIAL ends access immediately, the opposite of what the
      // questionnaire's copy promises, so a trial is told first. The gate reads
      // the cancel button's OWN flag, so the warning never disagrees with the
      // button it guards.
      cancelWarning: {
        show: trialCancel,
        trialEndDate: trialEndDate,
        hasTrialEndDate: !!trialEndDate,
      },
      // What leaving MIGHT cost, for the cancel neither the offer nor the trial
      // warning speaks to ([#341]). The dialog's copy is a retention-policy
      // statement, not a threat, so all this carries is whether it is owed.
      cancelRetention: {
        show: retentionCancel,
      },
      // The questionnaire the warning hands the customer to: its explanation and
      // the checkbox they must tick both state what THIS cancel does, so a trial
      // is never asked to attest to access it will not get.
      cancelForm: {
        trial: trialCancel,
      },
      // The saving already on the subscription (#325): how much comes off, and
      // which bills it comes off. Both are TEXT — a discount announced by a
      // colored pill alone is not announced at all.
      discount: {
        show: !!discount,
        label: discount ? `${discountOffText(discount)} off` : '',
        when: discount ? discountWhenText(discount, subscription.payment?.frequency) : '',
      },
      // The save offer the customer reads before the questionnaire (#268). Its
      // wording is built here, from the brand's own numbers and the cadence the
      // subscription is billed at, so the markup carries no discount at all.
      winbackOffer: {
        show: offerable,
        headline: offerable ? winbackHeadline(offer, subscription.payment?.frequency) : '',
      },
      buttons: {
        upgrade: !isPaid || rawStatus === 'cancelled',
        change: canChangePlan(account),
        manage: isPaid && rawStatus !== 'cancelled',
        cancel: canCancel,
        // Undo reads the SAME raw flag Change does, NEVER `account.cancelling`
        // (`pending && !trialing`): the provider's own portal can schedule a
        // cancellation on a TRIAL, and the derived flag would leave that account
        // with neither button.
        uncancel: uncancelSupported && isPaid && rawStatus === 'active' && subscription.cancellation?.pending === true,
      },
    },
  };
}

// Is a plan switch on the table at all? ONE home for the rule, read by the Change
// button and by the pricing page's preselect alike. Hidden while a cancellation
// is scheduled, off the SAME raw flag the backend guard reads: the providers swap
// the price, never the schedule, so it refuses the switch (`cancellation-pending`).
function canChangePlan(account) {
  return planSwitchSupported
    && account.active
    && account.subscription.cancellation.pending !== true;
}

// ─── Action Buttons ──────────────────────────────────────────

function setupActionButtons() {
  const $upgradeBtn = document.getElementById('upgrade-plan-btn');
  const $changeBtn = document.getElementById('change-plan-btn');
  const $manageBtn = document.getElementById('manage-billing-btn');

  if ($upgradeBtn) {
    $upgradeBtn.addEventListener('click', () => {
      trackBilling('upgrade_click');
      window.location.href = '/pricing';
    });
  }

  // The plan switcher modal itself opens declaratively (data-bs-toggle), the
  // same way the signin link modal does — this only records the intent
  if ($changeBtn) {
    $changeBtn.addEventListener('click', () => {
      trackBilling('change_plan_click');
    });
  }

  if ($manageBtn) {
    $manageBtn.addEventListener('click', () => {
      trackBilling('manage_billing_click');
      openBillingPortal();
    });
  }
}

// ─── Billing Portal ─────────────────────────────────────────

async function openBillingPortal() {
  const $manageBtn = document.getElementById('manage-billing-btn');
  const $btnText = $manageBtn?.querySelector('.button-text');
  const originalText = $btnText?.textContent;

  try {
    // Show loading state
    if ($manageBtn) $manageBtn.disabled = true;
    if ($btnText) $btnText.textContent = 'Opening...';

    const response = await omega.request(`/omega/payments/portal`, {
      method: 'POST',
      timeout: 15000,
      body: {
        returnUrl: window.location.href,
      },
    });

    if (response.url) {
      window.open(response.url, '_blank');
    } else {
      throw new Error('No portal URL returned');
    }
  } catch (error) {
    console.error('Failed to open billing portal:', error);
    omega.utilities.showNotification(error.message || 'Failed to open billing portal. Please try again later.', 'danger');
  } finally {
    if ($manageBtn) $manageBtn.disabled = false;
    if ($btnText) $btnText.textContent = originalText;
  }
}

// ─── Undo Cancellation ──────────────────────────────────────

function setupUncancelConfirm() {
  const $confirmBtn = document.getElementById('uncancel-confirm-btn');
  if (!$confirmBtn) {
    return;
  }

  $confirmBtn.addEventListener('click', () => uncancelSubscription($confirmBtn));
}

// Withdraw the scheduled cancellation so the subscription just keeps renewing.
// Nothing is charged today — the provider resumes the existing term.
async function uncancelSubscription($confirmBtn) {
  const $btnText = $confirmBtn.querySelector('.button-text');
  const originalText = $btnText?.textContent;

  trackBilling('uncancel_submit');

  try {
    // Show loading state
    $confirmBtn.disabled = true;
    if ($btnText) $btnText.textContent = 'Resuming...';

    await omega.request(`/omega/payments/uncancel`, {
      method: 'POST',
      timeout: 30000,
      body: {
        confirmed: true,
      },
    });

    logger.log('Cancellation withdrawn:', { productId: currentAccount?.subscription?.product?.id });

    // The webhook pipeline writes the real state — patch locally so the card
    // stops saying "cancellation scheduled" the moment the route succeeds
    const currentSub = currentAccount?.subscription;
    if (currentSub) {
      currentSub.cancellation = { pending: false };
      updateUI(currentAccount);
    }

    collapseUncancelConfirm();

    omega.utilities.showNotification('Your subscription will continue as normal. You were not charged today.', 'success');
  } catch (error) {
    logger.error('Failed to withdraw cancellation:', error);

    // The provider cannot resume a subscription AT ALL (the backend's
    // capability gate). The button is a dead end for this account, so retire it
    // for the session — the message already points at the billing portal, which
    // is the "Manage billing" button right beside it.
    if (error.properties?.additional?.code === 'not-supported-by-provider') {
      uncancelSupported = false;
      updateUI(currentAccount);
      collapseUncancelConfirm();
      omega.utilities.showNotification(error.message, { type: 'warning', timeout: 8000 });
    } else {
      omega.utilities.showNotification(error.message || 'Failed to resume your subscription. Please try again later.', 'danger');
    }
  } finally {
    $confirmBtn.disabled = false;
    if ($btnText) $btnText.textContent = originalText;
  }
}

function collapseUncancelConfirm() {
  const $confirm = document.getElementById('uncancel-subscription-confirm');
  if (!$confirm) {
    return;
  }

  const bsCollapse = bootstrap.Collapse.getInstance($confirm);
  if (bsCollapse) bsCollapse.hide();
}

// ─── Plan Switcher ──────────────────────────────────────────

function setupPlanSwitcher() {
  const $modal = document.getElementById('change-plan-modal');
  if (!$modal) {
    return;
  }

  const $cadence = document.getElementById('change-plan-cadence');
  const $options = document.getElementById('change-plan-options');
  const $confirmBtn = document.getElementById('change-plan-confirm-btn');

  // Rebuild the picker every time it opens — the plan it must exclude, and the
  // cadence it opens on, are whatever the account is on right now
  $modal.addEventListener('show.bs.modal', () => {
    switcherFrequency = defaultCadence();
    renderCadenceToggle($cadence);
    populatePlanOptions($options);
    $confirmBtn.disabled = true;
  });

  // Flipping the cadence re-prices every card, which rebuilds the radios: the
  // pick does not survive it, so neither does the enabled Confirm button
  $cadence.addEventListener('change', (event) => {
    switcherFrequency = event.target.value;
    populatePlanOptions($options);
    $confirmBtn.disabled = true;
  });

  // Nothing to confirm until a plan is picked
  $options.addEventListener('change', () => {
    $confirmBtn.disabled = !getSelectedPlan();
  });

  // The WHOLE card is the target, not just the head, which is a thin strip on
  // touch. Two things keep their own clicks: a label (the browser already checks
  // the radio, and a second check would fire a second change event) and a
  // feature's tooltip.
  $options.addEventListener('click', (event) => {
    if (event.target.closest('[data-bs-toggle="tooltip"]') || event.target.closest('label')) {
      return;
    }

    const $card = event.target.closest('.omega-plan-card');
    const $radio = $card?.previousElementSibling;

    if (!$radio || $radio.disabled || $radio.checked) {
      return;
    }

    $radio.checked = true;
    $radio.dispatchEvent(new Event('change', { bubbles: true }));
  });

  $confirmBtn.addEventListener('click', () => changePlan($confirmBtn, $modal));
}

// ─── Arriving from the pricing page ─────────────────────────

// The pricing page lands here as `?product=<id>&frequency=<cadence>#billing`. Read
// when the account loads, honoured once the tab is on screen: the modal cannot
// open while the section is `d-none`. The params are struck from the URL right
// here, so a refresh never reopens a modal the user closed.
function readPlanSwitchRequest() {
  const params = new URLSearchParams(window.location.search || '');
  const productId = params.get('product');

  if (!productId) {
    return;
  }

  pendingSwitch = { productId: productId, frequency: params.get('frequency') };

  params.delete('product');
  params.delete('frequency');

  const query = params.toString();
  window.history.replaceState({}, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash || ''}`);
}

// Open the switcher on the plan the pricing page named. A state that cannot
// switch at all lands on the billing tab plainly: while a cancellation is
// scheduled the Change button is hidden (the backend refuses the switch), and
// opening the modal anyway would offer a move that cannot happen.
function openRequestedPlanSwitch() {
  const request = pendingSwitch;
  pendingSwitch = null;

  const $modal = document.getElementById('change-plan-modal');
  if (!request || !$modal || !canChangePlan(currentAccount)) {
    return;
  }

  // Bootstrap's show() fires `show.bs.modal`, which is what renders the toggle
  // and the cards — so the picking below happens over the real thing.
  bootstrap.Modal.getOrCreateInstance($modal).show();

  // The cadence goes FIRST: flipping it re-prices and rebuilds every card, so
  // a plan picked before it would not survive the rebuild.
  if (request.frequency) {
    pickRadio(document.getElementById('change-plan-cadence'), (radio) => radio.value === request.frequency);
  }

  // Exactly the mechanism a card click uses — check the radio, announce it —
  // so Confirm arms the way it would have by hand.
  pickRadio(document.getElementById('change-plan-options'), (radio) => radio.value === request.productId && !radio.disabled);
}

// Check one radio inside a container and announce it the way a click does. The
// match is a PREDICATE, never a selector built from the URL.
function pickRadio($container, matches) {
  const $radio = [...($container?.querySelectorAll('input[type="radio"]') || [])].find(matches);

  if (!$radio || $radio.checked) {
    return;
  }

  $radio.checked = true;
  $radio.dispatchEvent(new Event('change', { bubbles: true }));
}

// The plans a live subscription can move to: the brand's subscription
// products, minus the free tier (leaving a paid plan is CANCELLING, not
// switching) and minus one-time purchases. The enterprise tier excludes
// itself — it carries no prices, so it is on sale at no cadence.
function switchableProducts() {
  return (paymentConfig?.products || [])
    .filter(product => (product.type || 'subscription') === 'subscription' && product.id !== 'basic');
}

// Every cadence the brand actually sells a switchable plan at, shortest first.
function availableCadences() {
  const sold = new Set(switchableProducts().flatMap(product => getAvailableFrequencies(product)));

  return FREQUENCIES.filter(frequency => sold.has(frequency));
}

// The cadence the modal opens on: the one the account is billed at, whenever
// the brand still sells it. A subscription with no recorded frequency opens on
// monthly, and a brand that doesn't sell monthly opens on its shortest cadence.
function defaultCadence() {
  const cadences = availableCadences();
  const current = currentAccount?.subscription?.payment?.frequency;

  if (current && cadences.includes(current)) {
    return current;
  }

  return cadences.includes('monthly') ? 'monthly' : (cadences[0] || 'monthly');
}

// The one cadence control, in the pricing page's own vocabulary
// (`omega-billing-toggle`): a segmented group of real radios that re-prices
// every card. A brand selling a single cadence gets no toggle — there is
// nothing to toggle between.
function renderCadenceToggle($container) {
  const cadences = availableCadences();

  // Nothing rendered means nothing reserved either — an empty container still
  // held its bottom margin, so a single-cadence brand opened on a gap.
  if (cadences.length < 2) {
    $container.innerHTML = '';
    $container.classList.add('d-none');
    return;
  }

  $container.classList.remove('d-none');

  const savings = annualSavingsPercent();

  const segments = cadences.map((frequency) => {
    const id = `change-plan-cadence-${frequency}`;
    const save = (frequency === 'annually' && savings > 0)
      ? ` <span class="omega-chip omega-chip--accent omega-billing-toggle__save ms-1">Save ${savings}%</span>`
      : '';

    return `
      <input type="radio" class="btn-check" name="change_plan_cadence" id="${id}" value="${omega.utilities.escapeHTML(frequency)}" autocomplete="off"${frequency === switcherFrequency ? ' checked' : ''}>
      <label class="btn" for="${id}">${CADENCE_LABELS[frequency] || frequency}${save}</label>
    `;
  }).join('');

  // The motion engine's own observer adopts a `data-omega-segmented` node and gives
  // it its thumb before the first paint. The thumb measures 0 while the modal is
  // hidden, and the engine's ResizeObserver re-places it once it shows.
  $container.innerHTML = `<div class="omega-billing-toggle" role="group" aria-label="Billing cadence" data-omega-segmented>${segments}</div>`;
}

// The honest annual discount: the best saving the catalog really offers across
// the plans on sale, the same arithmetic the pricing page's badge runs
// (`packages/web/src/pricing.js`). Annual pricing that doesn't beat twelve
// months of monthly earns no tag.
function annualSavingsPercent() {
  let best = 0;

  for (const product of switchableProducts()) {
    const monthly = resolvePlanPrice(product, 'monthly');
    const annually = resolvePlanPrice(product, 'annually');

    if (monthly <= 0 || annually <= 0) {
      continue;
    }

    const percent = Math.round((1 - (annually / (monthly * 12))) * 100);
    if (percent > best) {
      best = percent;
    }
  }

  return best;
}

// ONE card per plan the brand sells at the toggle's cadence. The plan the account
// is already on RENDERS, greyed out and not selectable, and is never dropped: a
// list without your plan reads as a bug, and a no-op switch could slip through
// when the subscription recorded no frequency.
function populatePlanOptions($container) {
  const subscription = currentAccount?.subscription || {};
  const currentProductId = subscription.product?.id;
  const currentFrequency = subscription.payment?.frequency;
  const currency = paymentConfig?.currency || 'USD';
  const frequency = switcherFrequency;

  const options = switchableProducts()
    .filter(product => getAvailableFrequencies(product).includes(frequency))
    .map(product => ({
      product: product,
      current: isCurrentPlan(product.id, frequency, currentProductId, currentFrequency),
    }));

  // Bootstrap keeps ONE instance per element and never learns the element is
  // gone: the bullets below are about to be replaced (every open, every
  // cadence flip), so retire their tooltips first or each pass leaks a set.
  disposeTooltips($container);

  if (options.length === 0) {
    $container.innerHTML = '<div class="text-muted small">There are no other plans to switch to right now.</div>';
    return;
  }

  const list = options.map(({ product, current }, i) => {
    // The bullets sit OUTSIDE the label (a list is not phrasing content), so the
    // radio points at them with aria-describedby — otherwise a screen reader
    // hears the plan's name and price and never its features.
    const featuresId = `change-plan-features-${i}`;
    const features = renderPlanFeatures(product, featuresId);
    const id = `change-plan-option-${i}`;

    return `
    <div class="omega-plan-option">
      <input class="btn-check" type="radio" name="change_plan_option" id="${id}" value="${omega.utilities.escapeHTML(product.id)}" data-frequency="${omega.utilities.escapeHTML(frequency)}" autocomplete="off"${current ? ' disabled' : ''}${features ? ` aria-describedby="${featuresId}"` : ''}>
      <div class="omega-plan-card${current ? ' omega-plan-card--current' : ''}">
        <label class="omega-plan-card__head" for="${id}">
          <span class="omega-plan-card__name">${omega.utilities.escapeHTML(product.name || product.id)}</span>
          ${current ? '<span class="omega-chip omega-plan-card__badge">Current plan</span>' : ''}
          <span class="omega-plan-card__price">${omega.utilities.escapeHTML(formatCurrency(resolvePlanPrice(product, frequency), currency))}<span class="omega-plan-card__per"> / ${FREQUENCY_LABELS[frequency] || frequency}</span></span>
        </label>
        ${features}
      </div>
    </div>
  `;
  }).join('');

  // Every card IS the current plan — a brand that sells a single plan. The
  // card still renders (the plan you are on is a fact worth seeing), with the
  // sentence that explains why nothing here is pickable.
  const nothingToPick = options.every(option => option.current)
    ? '<div class="text-muted small mt-3">There are no other plans to switch to right now.</div>'
    : '';

  $container.innerHTML = `${list}${nothingToPick}`;

  // The bullets are freshly injected, so the page-load pass never saw them
  initializeTooltips($container);
}

// Retire the tooltips of a container whose contents are about to be replaced.
function disposeTooltips($container) {
  $container.querySelectorAll('[data-bs-toggle="tooltip"]').forEach(($el) => {
    bootstrap.Tooltip.getInstance($el)?.dispose();
  });
}

// Is this option the plan the account is on right now? When the subscription
// carries no recorded frequency, the product id alone decides — deliberately
// conservative, so BOTH cadences disable instead of offering a switch the
// backend's same-plan guard would refuse anyway ([#237]).
function isCurrentPlan(productId, frequency, currentProductId, currentFrequency) {
  if (productId !== currentProductId) {
    return false;
  }

  return !currentFrequency || frequency === currentFrequency;
}

// A plan's headline features, from the features catalog and the product's own
// values, as the pricing card shows them. -1 means unlimited; `false` or absent
// means the tier does not include the feature. The definition is ALSO spelled out
// for assistive tech, since these bullets never take the focus a tooltip needs.
function renderPlanFeatures(product, id) {
  const catalog = featureCatalog();
  const values = product.features || {};
  const features = Object.keys(catalog)
    .filter((featureId) => values[featureId] !== undefined && values[featureId] !== false)
    .slice(0, HEADLINE_FEATURE_LIMIT)
    .map((featureId) => ({ id: featureId, ...catalog[featureId] }));

  if (features.length === 0) {
    return '';
  }

  const items = features.map((feature) => {
    const value = values[feature.id];
    const definition = feature.definition || null;
    let prefix = '';

    // A value only prints when it SAYS something: `true` is already the check, and
    // `''` adds nothing. A number always prints, zero included, since "0 Seats" is
    // the honest reading. Same visible output as the pricing composer's rule.
    if (value === -1) {
      prefix = 'Unlimited ';
    } else if (typeof value === 'number') {
      prefix = `${value.toLocaleString()} `;
    } else if (typeof value === 'string' && value !== '') {
      prefix = `${value} `;
    }

    const name = omega.utilities.escapeHTML(feature.name);
    const explained = definition
      ? `<span class="text-decoration-underline text-decoration-dotted cursor-help" data-bs-toggle="tooltip" data-bs-title="${omega.utilities.escapeHTML(definition)}">${name}</span><span class="visually-hidden"> &mdash; ${omega.utilities.escapeHTML(definition)}</span>`
      : name;

    return `<li><span class="omega-feature-check text-success"><i class="fa-solid fa-check fa-sm"></i></span><span>${omega.utilities.escapeHTML(prefix)}${explained}</span></li>`;
  });

  return `<ul class="omega-plan-card__features list-unstyled mb-0" id="${id}">${items.join('')}</ul>`;
}

// The FEATURES CATALOG — the ONE home of what a feature is called, what icon it
// wears and what its definition says. A product names only its value, so no copy
// here can disagree with the pricing page's
// ([#647](https://github.com/Omega-JS-Stack/omega/issues/647)).
function featureCatalog() {
  return omega.config?.features || {};
}

function getSelectedPlan() {
  const $selected = document.querySelector('input[name="change_plan_option"]:checked');
  if (!$selected) {
    return null;
  }

  return { productId: $selected.value, frequency: $selected.dataset.frequency };
}

// Move the live subscription onto another plan. The provider prorates the
// difference — no cancel-and-resubscribe, no second checkout.
async function changePlan($confirmBtn, $modal) {
  const selection = getSelectedPlan();
  if (!selection) {
    return;
  }

  const $btnText = $confirmBtn.querySelector('.button-text');
  const originalText = $btnText?.textContent;

  trackBilling('change_plan_submit');

  try {
    // Show loading state
    $confirmBtn.disabled = true;
    if ($btnText) $btnText.textContent = 'Changing...';

    await omega.request(`/omega/payments/plan`, {
      method: 'POST',
      timeout: 30000,
      body: {
        productId: selection.productId,
        frequency: selection.frequency,
        confirmed: true,
      },
    });

    logger.log('Plan change requested:', selection);

    // The webhook pipeline writes the real state — patch locally so the card
    // shows the plan they just picked
    const currentSub = currentAccount?.subscription;
    const product = paymentConfig?.products?.find(candidate => candidate.id === selection.productId);
    if (currentSub && product) {
      currentSub.product = { id: product.id, name: product.name };
      currentSub.payment = {
        ...currentSub.payment,
        frequency: selection.frequency,
        price: resolvePlanPrice(product, selection.frequency),
      };

      updateUI(currentAccount);
    }

    hidePlanSwitcher($modal);

    omega.utilities.showNotification(`You're now on the ${product?.name || selection.productId} plan. Your next invoice reflects the change.`, 'success');
  } catch (error) {
    logger.error('Failed to change plan:', error);

    // Same capability gate as uncancel: the provider cannot move a live
    // subscription at all, so retire the button for the session and let the
    // message send them to the billing portal
    if (error.properties?.additional?.code === 'not-supported-by-provider') {
      planSwitchSupported = false;
      updateUI(currentAccount);
      hidePlanSwitcher($modal);
      omega.utilities.showNotification(error.message, { type: 'warning', timeout: 8000 });
    } else {
      omega.utilities.showNotification(error.message || 'Failed to change your plan. Please try again later.', 'danger');
    }
  } finally {
    $confirmBtn.disabled = false;
    if ($btnText) $btnText.textContent = originalText;
  }
}

function hidePlanSwitcher($modal) {
  const bsModal = bootstrap.Modal.getInstance($modal);
  if (bsModal) bsModal.hide();
}

// ─── Trial Cancel Warning ───────────────────────────────────

// A trial cancel is warned before the questionnaire. That collapse toggle CANNOT
// be intercepted from the button: Bootstrap's data-api listens on `document` in
// the CAPTURE phase, so it runs first. Taking `data-bs-toggle` off the button
// (syncCancelTriggerToggle) is the only thing that stops it.
function setupTrialCancelWarning() {
  const $trigger = document.getElementById('cancel-subscription-trigger-btn');
  const $modal = document.getElementById('cancel-trial-warning-modal');

  if (!$trigger || !$modal) {
    return;
  }

  const $accordion = document.getElementById('cancel-subscription-accordion');

  $trigger.addEventListener('click', (event) => {
    if (!needsTrialCancelWarning()) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    // The button is a TOGGLE, and half of a toggle is closing. With the
    // questionnaire already open the warning has been shown and answered, so
    // this click only shuts it — warning again would leave the accordion with
    // no way closed at all.
    if ($accordion?.classList.contains('show')) {
      bootstrap.Collapse.getOrCreateInstance($accordion, { toggle: false }).hide();
      return;
    }

    // Open FIRST, count second: counting is the analytics providers' business
    // and this dialog is the customer's, so a blocked snippet must never be
    // able to leave this button doing nothing at all.
    bootstrap.Modal.getOrCreateInstance($modal).show();
    trackBilling('cancel_trial_warning_shown');
  }, true);

  // While the gate holds the trigger, Bootstrap does not count it as one of the
  // collapse's triggers and stops updating its expanded state. Mirror it off the
  // collapse itself, which covers every way the questionnaire opens or shuts.
  $accordion?.addEventListener('shown.bs.collapse', () => setCancelTriggerExpanded($trigger, true));
  $accordion?.addEventListener('hidden.bs.collapse', () => setCancelTriggerExpanded($trigger, false));

  document.getElementById('cancel-trial-continue-btn')?.addEventListener('click', () => {
    bootstrap.Modal.getInstance($modal)?.hide();

    if ($accordion) {
      bootstrap.Collapse.getOrCreateInstance($accordion, { toggle: false }).show();
    }

    trackBilling('cancel_trial_warning_continue');
  });

  document.getElementById('cancel-trial-keep-btn')?.addEventListener('click', () => {
    trackBilling('cancel_trial_warning_keep');
  });
}

// The collapse toggle on the "Cancel subscription" button: ON for a cancel that
// goes straight to the questionnaire, OFF for one that owes a dialog first.
// Bootstrap re-reads `[data-bs-toggle="collapse"]` on every click, so the
// attribute IS the switch.
function syncCancelTriggerToggle(warningOwed) {
  const $trigger = document.getElementById('cancel-subscription-trigger-btn');

  if (!$trigger) {
    return;
  }

  if (warningOwed) {
    $trigger.removeAttribute('data-bs-toggle');
  } else {
    $trigger.setAttribute('data-bs-toggle', 'collapse');
  }
}

// What Bootstrap's own `_addAriaAndCollapsedClass` would do for this trigger,
// for the states where it no longer tracks it.
function setCancelTriggerExpanded($trigger, isOpen) {
  $trigger.classList.toggle('collapsed', !isOpen);
  $trigger.setAttribute('aria-expanded', isOpen);
}

// Does the account on screen owe a warning before the questionnaire? Read off
// the SAME state the bindings render, so the gate and the button it guards can
// never disagree.
function needsTrialCancelWarning() {
  return buildBillingState(currentAccount).billing.cancelWarning.show === true;
}

// ─── Winback Offer ──────────────────────────────────────────

// A PAID cancel is pitched a discount on the next cycle before the questionnaire.
// The gate is setupTrialCancelWarning()'s, for the same reason. The two never want
// one click: a trial is warned, a paid cancel is offered, and `offersWinback()`
// reads the same state the button does.
function setupWinbackOffer() {
  const $trigger = document.getElementById('cancel-subscription-trigger-btn');
  const $modal = document.getElementById('cancel-winback-modal');

  if (!$trigger || !$modal) {
    return;
  }

  const $accordion = document.getElementById('cancel-subscription-accordion');

  $trigger.addEventListener('click', (event) => {
    if (!offersWinback()) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    // Half of a toggle is closing: with the questionnaire already open this
    // click only shuts it, exactly as the trial gate handles its own.
    if ($accordion?.classList.contains('show')) {
      bootstrap.Collapse.getOrCreateInstance($accordion, { toggle: false }).hide();
      return;
    }

    // Open FIRST, count second — a blocked analytics snippet must never be able
    // to leave this button doing nothing ([#283], [#306]).
    bootstrap.Modal.getOrCreateInstance($modal).show();
    trackBilling('winback_offer_shown');
  }, true);

  // Declining answers THIS attempt: the questionnaire opens behind the dialog
  // and nothing is retired ([#324]). The trigger keeps its gate, so shutting the
  // questionnaire and coming back to cancel meets the offer again.
  document.getElementById('cancel-winback-decline-btn')?.addEventListener('click', () => {
    bootstrap.Modal.getInstance($modal)?.hide();

    if ($accordion) {
      bootstrap.Collapse.getOrCreateInstance($accordion, { toggle: false }).show();
    }

    trackBilling('winback_offer_declined');
  });

  const $acceptBtn = document.getElementById('cancel-winback-accept-btn');

  $acceptBtn?.addEventListener('click', () => acceptWinbackOffer($acceptBtn, $modal, $accordion));
}

// Apply the discount to the live subscription and call the cancel off. The webhook
// pipeline writes whatever state changes, so the only thing patched locally is the
// discount the route hands back, which the billing card's indicator reads.
async function acceptWinbackOffer($acceptBtn, $modal, $accordion) {
  const $btnText = $acceptBtn.querySelector('.button-text');
  const originalText = $btnText?.textContent;

  try {
    // Show loading state
    $acceptBtn.disabled = true;
    if ($btnText) $btnText.textContent = 'Applying...';

    const response = await omega.request(`/omega/payments/winback`, {
      method: 'POST',
      timeout: 30000,
      body: {
        confirmed: true,
      },
    });

    logger.log('Winback offer accepted:', { productId: currentAccount?.subscription?.product?.id });

    claimWinbackOffer(response?.discount);

    bootstrap.Modal.getInstance($modal)?.hide();

    trackBilling('winback_offer_accepted');

    omega.utilities.showNotification('Your discount is applied to your next bill. Nothing else changes, and you can still cancel any time.', 'success');
  } catch (error) {
    logger.error('Failed to apply the winback offer:', error);

    // The refusals no retry fixes: retire the offer and open the questionnaire, so a
    // customer who came to cancel is never left in a dialog that cannot answer
    // them. `confirmation-required` is LEFT OFF on purpose: pressing the same
    // button again is the fix for it.
    const deadEndCodes = [
      'not-supported-by-provider',
      'offer-not-claimable',
      'offer-already-claimed',
      'offer-disabled',
      'no-active-subscription',
      'trial-not-eligible',
      'cancellation-pending',
      'missing-payment-details',
      'unknown-provider',
    ];
    if (deadEndCodes.includes(error.properties?.additional?.code)) {
      winbackSupported = false;
      updateUI(currentAccount);

      bootstrap.Modal.getInstance($modal)?.hide();

      if ($accordion) {
        bootstrap.Collapse.getOrCreateInstance($accordion, { toggle: false }).show();
      }

      omega.utilities.showNotification(error.message, { type: 'warning', timeout: 8000 });
    } else {
      // A failure is not a decline: the dialog stays up so the same button can
      // be pressed again.
      omega.utilities.showNotification(error.message || 'We could not apply your discount right now. Please try again later.', 'danger');
    }
  } finally {
    $acceptBtn.disabled = false;
    if ($btnText) $btnText.textContent = originalText;
  }
}

// The offer has been CLAIMED, so no later cancel attempt is pitched it again: the
// next click meets the retention warning. The claim's durable home is the
// backend's; the discount the route hands back is patched onto this page's account
// so the card shows the saving at once.
function claimWinbackOffer(discount) {
  winbackClaimed = true;

  const currentSub = currentAccount?.subscription;
  if (currentSub && discount?.valid === true) {
    // The route's response is the discount without its source. The persisted doc
    // carries source 'winback' (payments/winback/post.js), so this patch stamps the
    // same. It skips the doc's resourceId, which nothing on the client reads.
    currentSub.discount = { ...discount, source: 'winback' };
  }

  updateUI(currentAccount);
}

// Is a save offer owed before the questionnaire? Read off the SAME state the
// bindings render, so the gate and the dialog can never disagree.
function offersWinback() {
  return buildBillingState(currentAccount).billing.winbackOffer.show === true;
}

// ─── Retention Warning ──────────────────────────────────────

// The cancel flow's LAST word: a cancel owed neither the save offer nor the trial
// warning is told what leaving might cost, as the retention policy states it. The
// gate is setupTrialCancelWarning()'s, and `needsRetentionWarning()` reads the same
// state the other two do, so only one dialog is ever owed.
function setupRetentionWarning() {
  const $trigger = document.getElementById('cancel-subscription-trigger-btn');
  const $modal = document.getElementById('cancel-retention-modal');

  if (!$trigger || !$modal) {
    return;
  }

  const $accordion = document.getElementById('cancel-subscription-accordion');

  $trigger.addEventListener('click', (event) => {
    if (!needsRetentionWarning()) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    // Half of a toggle is closing: with the questionnaire already open this
    // click only shuts it, exactly as the other two gates handle their own.
    if ($accordion?.classList.contains('show')) {
      bootstrap.Collapse.getOrCreateInstance($accordion, { toggle: false }).hide();
      return;
    }

    // Open FIRST, count second: a blocked analytics snippet must never be able
    // to leave this button doing nothing ([#283], [#306]).
    bootstrap.Modal.getOrCreateInstance($modal).show();
    trackBilling('cancel_retention_warning_shown');
  }, true);

  document.getElementById('cancel-retention-continue-btn')?.addEventListener('click', () => {
    bootstrap.Modal.getInstance($modal)?.hide();

    if ($accordion) {
      bootstrap.Collapse.getOrCreateInstance($accordion, { toggle: false }).show();
    }

    trackBilling('cancel_retention_warning_continue');
  });

  document.getElementById('cancel-retention-keep-btn')?.addEventListener('click', () => {
    trackBilling('cancel_retention_warning_keep');
  });
}

// Is the retention warning owed before the questionnaire? Read off the SAME
// state the bindings render, so the gate and the dialog can never disagree.
function needsRetentionWarning() {
  return buildBillingState(currentAccount).billing.cancelRetention.show === true;
}

// What a discount is WORTH, in the brand's own numbers: a flat amount off in
// the brand's currency, or a percentage. ONE home, read by the offer being
// pitched (#268) and by the discount already applied (#325) — two spellings of
// the same number read as two different discounts.
function discountOffText(discount) {
  return discount.amount > 0
    ? formatCurrency(discount.amount, paymentConfig?.currency || 'USD')
    : `${discount.percent}%`;
}

// Which bills an applied discount comes off, in the cadence the subscription is
// actually billed at. A permanent cut does not promise a single cycle.
function discountWhenText(discount, frequency) {
  if (discount.duration === 'forever') {
    return 'Applied to every bill for as long as you stay';
  }

  return `Applied to your next ${FREQUENCY_LABELS[frequency] || 'bill'}`;
}

// What the offer SAYS: the brand's own number and the cadence the subscription
// is billed at, in the dialog's promotional voice (#323) — short, forward, and
// the whole pitch in one line.
function winbackHeadline(offer, frequency) {
  const off = discountOffText(offer);

  if (offer.duration === 'forever') {
    return `Take ${off} off for as long as you stay`;
  }

  return `Take ${off} off your next ${FREQUENCY_LABELS[frequency] || 'cycle'}`;
}

// ─── Cancellation Form ──────────────────────────────────────

function setupCancellationForm() {
  const $form = document.getElementById('cancel-subscription-form');
  if (!$form) {
    return;
  }

  // Populate randomized reasons
  populateCancelReasons();

  cancelFormManager = new FormManager(omega, '#cancel-subscription-form', {
    allowResubmit: false,
    warnOnUnsavedChanges: false,
    submittingText: 'Cancelling...',
    submittedText: 'Subscription Cancelled',
  });

  cancelFormManager.on('submit', async ({ data }) => {
    // Get selected reason
    const $selectedReason = document.querySelector('input[name="cancel_reason"]:checked');
    const reason = $selectedReason?.value || '';

    // Capture state BEFORE the API call — the auth listener may update currentAccount
    // with Firestore data (cancellation.pending=true) before we reach the post-cancel code
    const planBeforeCancel = currentAccount.plan;
    const isTrialCancel = currentAccount.trialing;

    logger.log('Cancelling:', { plan: planBeforeCancel, isTrialCancel });

    trackBilling('cancel_submit');

    const response = await omega.request(`/omega/payments/cancel`, {
      method: 'POST',
      timeout: 30000,
      body: {
        reason: reason,
        feedback: data.feedback || '',
        confirmed: true,
      },
    });

    if (response.error) {
      throw new Error(response.message || 'Failed to cancel subscription. Please try again.');
    }

    logger.log('Cancel complete:', { isTrialCancel, productId: currentAccount?.subscription?.product?.id });

    if (isTrialCancel) {
      cancelFormManager.showSuccess('Your trial has been cancelled. You\'ve been moved to the free plan. You can subscribe again anytime.');
    } else {
      cancelFormManager.showSuccess('Your subscription has been cancelled. You\'ll continue to have access until the end of your current billing period.');
    }

    // Collapse the cancel form after a short delay
    setTimeout(() => {
      const $accordion = document.getElementById('cancel-subscription-accordion');
      if ($accordion) {
        const bsCollapse = bootstrap.Collapse.getInstance($accordion);
        if (bsCollapse) bsCollapse.hide();
      }
    }, 1000);

    // Update the UI to reflect cancellation
    // Re-read currentAccount.subscription since the auth listener may have replaced it
    const currentSub = currentAccount?.subscription;
    if (currentSub) {
      if (isTrialCancel) {
        // Trial cancellations are immediate — downgrade to basic
        currentSub.status = 'cancelled';
        currentSub.product = { id: 'basic', name: 'Basic' };
        currentSub.cancellation = {
          pending: false,
          date: {
            timestamp: new Date().toISOString(),
            timestampUNIX: Math.floor(Date.now() / 1000),
          },
        };
      } else {
        // Non-trial cancellations are pending until end of billing period
        const expiresUnix = currentSub.expires?.timestampUNIX || 0;
        currentSub.cancellation = {
          pending: true,
          date: {
            timestamp: new Date(expiresUnix * 1000).toISOString(),
            timestampUNIX: expiresUnix,
          },
        };
      }

      logger.log('UI update after cancel:', { status: currentSub.status, productId: currentSub.product?.id, cancellationPending: currentSub.cancellation?.pending });

      updateUI(currentAccount);
    }
  });
}

function populateCancelReasons() {
  const $container = document.getElementById('cancel-reasons-container');
  if (!$container) {
    return;
  }

  const reasons = [...CANCEL_REASONS];
  const other = reasons.pop(); // Remove 'Other' from the end
  const shuffled = [...shuffleArray(reasons), other]; // Shuffle rest, append 'Other' last

  $container.innerHTML = shuffled.map((reason, i) => `
    <div class="form-check mb-2">
      <input class="form-check-input" type="radio" name="cancel_reason" id="cancel-reason-${i}" value="${omega.utilities.escapeHTML(reason)}">
      <label class="form-check-label" for="cancel-reason-${i}">${omega.utilities.escapeHTML(reason)}</label>
    </div>
  `).join('');
}

// ─── Usage Metrics ───────────────────────────────────────────

// A card per COUNTED feature the catalog defines. The arithmetic is
// @omega.js/account's, the same module the backend's gate reads, so a card can
// never draw a limit the gate would not enforce.
function updateUsageInfo(account) {
  const $container = document.getElementById('usage-metrics-container');

  if (!$container) {
    return;
  }

  // The EFFECTIVE plan (basic if cancelled/suspended) is the one whose numbers apply
  const product = paymentConfig?.products?.find(p => p.id === account.plan);
  const catalog = featureCatalog();

  const features = resolveFeatures({ catalog, product: product || {}, account })
    .filter((feature) => feature.counted && feature.limit !== 0);

  // Clear container
  $container.innerHTML = '';

  if (features.length === 0) {
    $container.innerHTML = '<div class="text-muted">Usage tracking not available for this plan.</div>';
    return;
  }

  $container.innerHTML = features.map(renderUsageCard).join('');

  initializeTooltips($container);
}

// One feature's card: the month figure as the headline, a bar filled to the
// share used, and a foot row with the day figure (paced features only) and the
// moment each counter resets, in the viewer's local time. A limit of -1 is
// unlimited: no share can be honest about it, so it gets no bar and no resets.
function renderUsageCard(feature) {
  const escape = omega.utilities.escapeHTML;
  const format = (value) => escape(formatMetricValue(feature.id, value));
  const isUnlimited = feature.limit < 0;
  const percent = isUnlimited ? 0 : Math.min(100, Math.round((feature.used / feature.limit) * 100));

  // The catalog's `icon` IS the class string (#929), emitted verbatim.
  const icon = feature.icon
    ? `<i class="${escape(feature.icon)} fa-sm omega-usage-card__icon"></i>`
    : '';
  const name = feature.definition
    ? `<span class="text-decoration-underline text-decoration-dotted cursor-help" data-bs-toggle="tooltip" data-bs-title="${escape(feature.definition)}">${escape(feature.name)}</span>`
      + `<span class="visually-hidden"> &mdash; ${escape(feature.definition)}</span>`
    : escape(feature.name);

  // Only an override ABOVE the plan is a gift worth naming; a lower one is
  // still the limit the card draws, with nothing to claim.
  const extra = feature.override !== null ? feature.override - feature.planLimit : 0;
  const credits = extra > 0
    ? `<span class="omega-chip omega-usage-card__credits">+${format(extra)} credits</span>`
    : '';

  let modifier = '';
  if (percent >= 80) {
    modifier = ' omega-usage-card--danger';
  } else if (percent >= 50) {
    modifier = ' omega-usage-card--warn';
  }

  const headline = isUnlimited
    ? 'Unlimited'
    : `${format(feature.used)} of ${format(feature.limit)}`;

  const bar = isUnlimited
    ? ''
    : `
          <div class="omega-usage-card__bar" role="progressbar"
               aria-valuenow="${percent}" aria-valuemin="0" aria-valuemax="100"
               aria-label="${escape(`${feature.name} used this month`)}">
            <div class="omega-usage-card__fill" style="width: ${percent}%"></div>
          </div>`;

  const foot = [
    feature.day.limit >= 0
      ? `<span>${format(feature.day.left)} of ${format(feature.day.limit)} left today</span>`
        + `<span>Day resets ${escape(nextReset('day').toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }))}</span>`
      : '',
    isUnlimited
      ? ''
      : `<span>Month resets ${escape(nextReset('month').toLocaleDateString(undefined, { month: 'short', day: 'numeric' }))}</span>`,
  ].join('');

  return `
        <div class="omega-usage-card${modifier}">
          <div class="omega-usage-card__head">
            <span class="omega-usage-card__name">${icon}${name}</span>${credits}
          </div>
          <div class="omega-usage-card__figure">${headline}</div>${bar}
          ${foot ? `<div class="omega-usage-card__foot">${foot}</div>` : ''}
        </div>
      `;
}

// ─── Helpers ─────────────────────────────────────────────────

function getDisplayName(subscription) {
  // Use backend-provided product name first
  if (subscription.product?.name && subscription.product.name !== 'Basic') {
    return subscription.product.name;
  }

  // Fall back to config product name
  const productId = subscription.product?.id || 'basic';
  const product = paymentConfig?.products?.find(p => p.id === productId);
  return product?.name || 'Free';
}

// A plan's price at one frequency (a price entry is either `{ amount: N }` or
// a plain `N`, the same two shapes checkout resolves)
function resolvePlanPrice(product, frequency) {
  const entry = product.prices?.[frequency];
  if (entry == null) {
    return 0;
  }

  return typeof entry === 'object' ? (entry.amount || 0) : Number(entry) || 0;
}

// How one details slot is drawn: a known value at full ink, an unknown one in
// the muted placeholder's own class.
function detailClass(value) {
  return value ? DETAIL_CLASS : UNKNOWN_DETAIL_CLASS;
}

// A UNIX timestamp as the local short date, or '' when there is no date to
// show — the caller decides what an absent date means for its own line.
function formatDate(timestampUNIX) {
  return (timestampUNIX && timestampUNIX > 0)
    ? new Date(timestampUNIX * 1000).toLocaleDateString()
    : '';
}

function formatCurrency(amount, currency) {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: (currency || 'USD').toUpperCase(),
  }).format(amount); // amount is already in display dollars
}

// A feature's value in the units it is counted in. The NAME is never derived
// here any more — the catalog holds it (#647), so a brand that renames a
// feature renames it in one place.
function formatMetricValue(metricId, value) {
  if (metricId === 'storage' || metricId === 'bandwidth') {
    return formatBytes(value);
  }
  return value.toLocaleString();
}

function formatBytes(bytes, decimals = 2) {
  if (bytes === 0) {
    return '0 Bytes';
  }

  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));

  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(dm))} ${sizes[i]}`;
}

function shuffleArray(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// ─── Tracking ────────────────────────────────────────────────

// Counting a billing action may never COST the customer that action. Every caller
// counts before it acts, and an ad blocker leaves a provider's global undefined,
// so never name one here: a ReferenceError would make a dead button. `event()`
// guards each provider on its own.
function trackBilling(action) {
  event('user_billing_action', {
    action: action,
  });
}
