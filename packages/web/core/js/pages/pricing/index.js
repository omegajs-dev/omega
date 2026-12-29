// Libraries
import { getSaleName } from '__main_assets__/js/libs/sale-name.js';
import omega from '@omega.js/web/runtime';
import { WAKEUP_ROUTE } from '@omega.js/client/modules/request.js';
import { parseCountTarget, formatCount, prefersReducedMotion } from '@omega.js/client/modules/motion.js';
import { event } from '__main_assets__/js/libs/analytics.js';
import { toDecimal } from '@omega.js/client/modules/amounts.js';
import { brandMoney, getCurrency, getProductById, isBrandCurrency, productAmount } from '__main_assets__/js/libs/payment-config.js';
import { ONE_TIME_FREQUENCY, resolveFrequency } from '../payment/checkout/modules/state.js';

// Module
export default () => {
  return new Promise(async function (resolve) {
    // Initialize when DOM is ready
    await omega.dom.ready();

    setupBillingToggle();
    setupPlanButtons();
    setupCurrentPlanIndicator();

    // Warm the backend the moment the page loads: every plan button leads to
    // checkout, and checkout's first call is a backend POST. Fire-and-forget
    // and unauthenticated: the backend answers a wakeup before it loads a
    // route.
    omega.request(WAKEUP_ROUTE, { wakeup: true });

    // Setup promo countdown (wait until mouse is not over nav)
    waitForNavUnhover();

    // Resolve after initialization
    return resolve();
  });
};

// Configuration
const config = {
  selectors: {
    billingRadios: 'input[name="billing"]',
    amountElements: '.amount',
    billingInfoElements: '.billing-info',
    pricePerUnitElements: '.price-per-unit',
    planButtons: '.btn-primary',
    cardTitle: '.card-title'
  }
};

// Setup billing toggle functionality
function setupBillingToggle() {
  const $billingRadios = document.querySelectorAll(config.selectors.billingRadios);
  const $amountElements = document.querySelectorAll(config.selectors.amountElements);
  const $billingInfoElements = document.querySelectorAll(config.selectors.billingInfoElements);
  const $pricePerUnitElements = document.querySelectorAll(config.selectors.pricePerUnitElements);

  // Debug log to check if elements are found
  console.log('Amount elements found:', $amountElements.length);
  console.log('Billing info elements found:', $billingInfoElements.length);
  console.log('Price per unit elements found:', $pricePerUnitElements.length);

  $billingRadios.forEach(radio => {
    radio.addEventListener('change', function() {
      const billingType = this.dataset.billing;
      console.log('Billing type changed to:', billingType);

      // Update button styling for toggle buttons
      updateToggleButtons(this);

      trackPricingToggle(billingType);
      updatePricing(billingType, $amountElements, $billingInfoElements, $pricePerUnitElements);
    });
  });

  // Initialize toggle button styling on page load
  const $checkedRadio = document.querySelector(`${config.selectors.billingRadios}:checked`);
  if ($checkedRadio) {
    updateToggleButtons($checkedRadio);
  }
}

// Update toggle button styling
function updateToggleButtons(activeRadio) {
  // Find all toggle buttons (labels for the radio inputs)
  const toggleGroup = activeRadio.closest('.btn-group, .btn-group-toggle');
  if (!toggleGroup) return;

  const allButtons = toggleGroup.querySelectorAll('label.btn');

  console.log('Toggle group found:', toggleGroup);
  console.log('All buttons found:', allButtons.length);
  console.log('Active radio:', activeRadio);

  allButtons.forEach(button => {
    // Remove all button classes first
    button.classList.remove('btn-primary', 'btn-outline-adaptive');

    // Check if this button's for attribute matches the active radio's id
    const forAttribute = button.getAttribute('for');
    const isActive = forAttribute && forAttribute === activeRadio.id;

    console.log('Button for:', forAttribute, 'Radio id:', activeRadio.id, 'Is active:', isActive);

    if (isActive) {
      // Active button - make it outline primary
      button.classList.add('btn-primary');
    } else {
      // Inactive button - make it outline adaptive
      button.classList.add('btn-outline-adaptive');
    }
  });
}

// Tween a numeric text swap (prices glide between billing periods); falls
// back to an instant swap for non-numeric text or reduced motion.
const PRICE_TWEEN_MS = 450;

function animateNumericText($el, newText) {
  const from = parseCountTarget($el.textContent);
  const to = parseCountTarget(newText);

  if (!from || !to || from.value === to.value || prefersReducedMotion()) {
    $el.textContent = newText;
    return;
  }

  // Rapid toggling cancels the in-flight tween
  if ($el._priceTween) {
    cancelAnimationFrame($el._priceTween);
  }

  const start = performance.now();
  const tick = (now) => {
    const progress = Math.min((now - start) / PRICE_TWEEN_MS, 1);
    const eased = 1 - ((1 - progress) ** 3);

    if (progress < 1) {
      $el.textContent = formatCount(to, from.value + ((to.value - from.value) * eased));
      $el._priceTween = requestAnimationFrame(tick);
    } else {
      $el.textContent = newText;
      $el._priceTween = null;
    }
  };
  $el._priceTween = requestAnimationFrame(tick);
}

// Update pricing display based on billing type
function updatePricing(billingType, amountElements, billingInfoElements, pricePerUnitElements) {
  // Update prices (tweened — the numbers glide between billing periods)
  amountElements.forEach(amount => {
    const newPrice = billingType === 'monthly'
      ? amount.dataset.monthly
      : amount.dataset.annually;

    animateNumericText(amount, newPrice);
  });

  // Update billing info
  billingInfoElements.forEach(info => {
    const newText = billingType === 'monthly'
      ? info.dataset.monthly
      : info.dataset.annually;

    info.textContent = newText;
  });

  // Update price per unit (tweened, same as the headline amounts)
  pricePerUnitElements.forEach(pricePerUnit => {
    const newPricePerUnit = billingType === 'monthly'
      ? pricePerUnit.dataset.monthly
      : pricePerUnit.dataset.annually;

    animateNumericText(pricePerUnit, newPricePerUnit);
  });
}

// Setup plan button click handlers
function setupPlanButtons() {
  // Select all buttons with data-plan-id attribute
  const $planButtons = document.querySelectorAll('button[data-plan-id]');

  $planButtons.forEach(button => {
    button.addEventListener('click', function() {
      handlePlanSelection(this);
    });
  });

  // The enterprise tier is a LINK in its own row (no checkout, no cart) — the
  // browser does the navigating, we only track the intent on the way out
  document.querySelectorAll('a[data-plan-enterprise]').forEach($link => {
    $link.addEventListener('click', function() {
      trackEnterpriseContact();
    });
  });
}

// The price the checkout behind this button opens with, so both steps report one value.
// Never the card's text, which shows a monthly share. A choice the config does not sell
// is 0: its visitor still goes on to the checkout.
function listPrice(planId, cadence) {
  const product = getProductById(planId);
  const frequency = resolveFrequency(product, cadence);

  return frequency in (product?.unitAmount || {}) ? productAmount(product, frequency) : 0;
}

// Handle plan selection
function handlePlanSelection(button) {
  const planId = button.dataset.planId;
  const planType = button.dataset.planType;
  const billingType = document.querySelector(`${config.selectors.billingRadios}:checked`)?.dataset.billing || 'monthly';
  // The cadence the card shows on this toggle side: a weekly-only plan bills weekly on both
  const cadence = billingType === 'annually' ? button.dataset.cadenceAnnually : button.dataset.cadenceMonthly;

  if (!planId) {
    omega.sentry.captureException(new Error('Plan ID missing from button'));
    return;
  }

  // A subscriber switching plans has nothing to check out: the billing section
  // reads these params and opens its change-plan modal preselected. Returns BEFORE
  // the add-to-cart pair below on purpose, or every plan switch would fire a
  // conversion event at three networks.
  if (button.dataset.planAction === 'switch') {
    const switchUrl = new URL('/dashboard/account', window.location.origin);
    switchUrl.searchParams.set('product', planId);
    switchUrl.searchParams.set('frequency', cadence);
    switchUrl.hash = 'billing';

    window.location.href = switchUrl.toString();
    return;
  }

  // Get plan name and price for analytics
  const card = button.closest('.card');
  const planNameElement = card?.querySelector('.h3, .h2, .card-title');
  const planName = planNameElement?.textContent || planId;
  const unitAmount = listPrice(planId, cadence);

  // Track add to cart event
  trackAddToCart(planId, planName, unitAmount, cadence, planType);

  // Log for debugging
  console.log(`Added to cart: ${planId} (${planType}, ${cadence} frequency) - ${brandMoney(unitAmount)}`);

  // Special handling for enterprise plan
  if (planId === 'enterprise') {
    trackEnterpriseContact();
    window.location.href = '/contact';
    return;
  }

  // Build URL going directly to checkout (skip cart page)
  const url = new URL('/payment/checkout', window.location.origin);
  url.searchParams.set('product', planId);

  // Billing frequency only applies to subscriptions — one-time products
  // have a single price (payment.products type drives this via data-plan-type)
  if (planType === 'subscription') {
    url.searchParams.set('frequency', cadence);
  }

  // Redirect directly to checkout
  window.location.href = url.toString();
}

// Tracking functions
function trackPricingToggle(billingType) {
  event('pricing_toggle', {
    billing_type: billingType
  });
}

function trackAddToCart(planId, planName, unitAmount, billingType, planType) {
  const isSubscription = planType === 'subscription';
  // The services read a decimal beside its currency
  const price = Number(toDecimal(unitAmount, getCurrency()));

  const items = [{
    item_id: planId,
    item_name: planName,
    item_category: planType,
    // The cadence toggle says nothing about a one-time product: `begin_checkout`
    // and `purchase` both name it `once`, so this event must too.
    item_variant: isSubscription ? billingType : ONE_TIME_FREQUENCY,
    price: price,
    quantity: 1
  }];

  event('add_to_cart', {
    currency: getCurrency(),
    value: price,
    items: items
  });
}

function trackEnterpriseContact() {
  event('contact_enterprise', {
    from_page: 'pricing'
  });
}

function waitForNavUnhover() {
  function checkAndRun() {
    const $nav = document.querySelector('nav');

    if (!$nav) {
      // If no nav element found, just run immediately
      setupPromoCountdown();
      return;
    }

    const isHovering = $nav.matches(':hover');

    if (isHovering) {
      // Mouse is over nav, restart timer
      setTimeout(checkAndRun, 1000);
    } else {
      // Mouse is not over nav, safe to run
      setupPromoCountdown();
    }
  }

  // Always wait 1 second first, then check
  setTimeout(checkAndRun, 1000);
}

function setupPromoCountdown() {
  const $countdownEl = document.getElementById('pricing-promo-countdown');
  const $promoTextEl = document.getElementById('pricing-promo-text');

  if (!$countdownEl || !$promoTextEl) {
    return;
  }

  const { saleName } = getSaleName();

  $promoTextEl.textContent = saleName;

  const twoDaysInMs = 2 * 24 * 60 * 60 * 1000;
  const cycleStart = Math.floor(Date.now() / twoDaysInMs) * twoDaysInMs;
  const cycleEnd = cycleStart + twoDaysInMs;

  function updateCountdown() {
    const now = new Date();
    const diff = cycleEnd - now.getTime();

    if (diff <= 0) {
      $countdownEl.textContent = '0d : 00h : 00m : 00s';
      return;
    }

    const days = Math.floor(diff / (1000 * 60 * 60 * 24));
    const hours = String(Math.floor((diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60))).padStart(2, '0');
    const minutes = String(Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60))).padStart(2, '0');
    const seconds = String(Math.floor((diff % (1000 * 60)) / 1000)).padStart(2, '0');

    $countdownEl.textContent = `${days}d : ${hours}h : ${minutes}m : ${seconds}s`;
  }

  // Initial call and interval setup
  updateCountdown();
  setInterval(updateCountdown, 1000);

  // Adjust navbar offset to account for banner height
  adjustNavbarOffset();
}

// The classes a plan button's mark takes away and adds
const BUTTON_LOOKS = ['btn-primary', 'btn-outline-adaptive', 'btn-adaptive'];

// Keep the buttons to the person's plan: at each change of the account the marked ones are put
// back as they were built, then the plan of now is marked
function setupCurrentPlanIndicator() {
  const built = new Map([...document.querySelectorAll('button[data-plan-id]')].map(($button) => [$button, {
    html: $button.innerHTML,
    disabled: $button.disabled,
    looks: BUTTON_LOOKS.filter((look) => $button.classList.contains(look)),
  }]));
  let marked = [];

  omega.auth.listen({}, ({ user }) => {
    marked.forEach(($button) => putBack($button, built.get($button)));
    marked = markPlans([...built.keys()], user);
  });
}

// Put one plan button back as it was built
function putBack($button, { html, disabled, looks }) {
  $button.innerHTML = html;
  $button.disabled = disabled;
  $button.classList.remove(...BUTTON_LOOKS);
  $button.classList.add(...looks);
  delete $button.dataset.planAction;
}

// Mark the buttons a subscriber reads another way, by the plan that is active, and answer them
function markPlans($buttons, user) {
  if (!user.active) {
    return [];
  }

  // Mark current plan button
  const $current = $buttons.filter(($button) => $button.dataset.planId === user.plan);
  $current.forEach(($button) => {
    $button.disabled = true;
    $button.textContent = 'Current Plan';
    $button.classList.remove(...BUTTON_LOOKS);
    $button.classList.add('btn-adaptive');
  });

  // A subscription with a scheduled cancellation cannot switch: the backend
  // refuses it and the billing page hides its Change button, so "Switch to this
  // plan" would lead to a modal that will not open. Those buttons keep the CTA
  // they were authored with, and so they do on a plan billed in another currency.
  if (user.subscription.cancellation.pending === true || !isBrandCurrency(user.subscription)) {
    return $current;
  }

  // Update other subscription buttons to "Switch to this plan"; one-time
  // products and the enterprise contact button keep their own CTAs. The stamped
  // action sends the click to the billing page's switcher, never to checkout: a
  // subscriber switching plans is not buying a second one.
  const $others = $buttons.filter(($button) => ![user.plan, 'enterprise'].includes($button.dataset.planId) && $button.dataset.planType === 'subscription');
  $others.forEach(($button) => {
    $button.textContent = 'Switch to This Plan';
    $button.dataset.planAction = 'switch';
  });

  return [...$current, ...$others];
}

function adjustNavbarOffset() {
  const $promoBanner = document.getElementById('pricing-promo-banner');
  // The fixed nav the banner pushes down
  const $nav = document.querySelector('.omega-nav');

  if (!$promoBanner || !$nav) {
    return;
  }

  // Remove hidden attribute
  $promoBanner.removeAttribute('hidden');

  // The close button puts the banner and the nav back where they started
  document.getElementById('pricing-promo-close').addEventListener('click', resetNavbarOffset);

  // Full banner height — the banner sits entirely ABOVE the nav, never
  // bleeding into it (the nav's margin transition makes the push-down glide)
  const bannerOffset = $promoBanner.offsetHeight;

  // Push navbar down to make room for banner. ONLY the nav moves: adding the
  // height to the opening section's padding too would drop the whole page a second
  // into the visit. The page's own CSS holds whatever room the banner needs.
  $nav.style.marginTop = `${bannerOffset}px`;
}

// Close the promo banner and give the nav back the room it lent it
function resetNavbarOffset() {
  document.getElementById('pricing-promo-banner').hidden = true;
  document.querySelector('.omega-nav').style.marginTop = '';
}
