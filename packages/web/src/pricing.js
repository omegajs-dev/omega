/**
 * Pricing view-model composer: `payment.products` is the ONLY source for pricing
 * pages. No catalog → null, so a theme renders an honest empty state, never
 * fictional plans. The top-level `features` catalog decides row order and copy; a
 * product names only its VALUE (-1 is Unlimited, `false` or absent is not included).
 *
 * Optional presentation fields on a product: `tagline`, `popular`, `url` (the CTA),
 * `enterprise` (the "talk to us" tier: its own row, in neither card lane), and
 * `hidden`, which drops it from every pricing lane while every provider still
 * creates it and checkout still sells it by id.
 */

const Logger = require('@omega.js/devkit/logger');
const { SUBSCRIPTION_CADENCES, MONTHS_PER_CADENCE } = require('@omega.js/config');

const logger = new Logger('pricing');

/**
 * Normalize a feature value for display: -1 is the catalog's "unlimited"
 * sentinel; undefined stays null so templates can render name-only features.
 * @param {*} value - raw feature/limit value
 * @returns {*} display value or null
 */
function normalizeValue(value) {
  if (value === undefined || value === null) return null;
  if (value === -1) return 'Unlimited';
  return value;
}

/**
 * Compose a product's display features: the FEATURES CATALOG supplies the row
 * order, the name, the icon and the definition; the product supplies only the
 * value. A feature the product does not name — or names `false` — is not part
 * of that tier and renders nowhere.
 * @param {object} product - catalog entry (payment.products)
 * @param {object} catalog - the top-level `features` catalog
 * @returns {Array<object>} [{ id, name, icon, definition, value }]
 * @throws {Error} on a features LIST (the old shape), naming the migration
 */
function composeFeatures(product, catalog) {
  const values = (product && product.features) || {};

  // On the old display LIST every key lookup below misses, so an unmigrated brand
  // would get cards with no bullets and an empty comparison matrix. The config
  // validator refuses the shape earlier; this is the backstop for readers that
  // reach the composer without it.
  if (Array.isArray(values)) {
    throw new Error(
      `payment.products "${(product && product.id) || 'unnamed'}" carries the old features LIST: `
      + 'write `features: { requests: 100, support: true }` and define each feature ONCE in the '
      + 'top-level `features` catalog (docs/shared/breaking-changes.md § Plan limits become the features catalog)',
    );
  }

  return Object.keys(catalog)
    .filter((id) => values[id] !== undefined && values[id] !== false)
    .map((id) => ({
      id: id,
      name: catalog[id].name || id,
      icon: catalog[id].icon || null,
      definition: catalog[id].definition || null,
      value: normalizeValue(values[id]),
    }));
}

/**
 * The cadences a plan sells: those it prices above 0. A plan selling none is free.
 * @param {object} prices - the plan's prices, by cadence
 * @returns {Array<string>} in SUBSCRIPTION_CADENCES order
 */
function soldCadences(prices) {
  return SUBSCRIPTION_CADENCES.filter((cadence) => prices[cadence] > 0);
}

/**
 * What a paid card shows with one billing-toggle side checked: that side's cadence
 * when the plan sells it, else the other toggle cadence, else weekly, else daily.
 * An annual price shows as its monthly equivalent, FLOORED, so it never claims
 * more than a twelfth of what is actually charged.
 * @param {object} prices - the plan's prices, by cadence
 * @param {Array<string>} sold - the cadences the plan sells (priced above 0)
 * @param {string} side - `monthly` or `annually`
 * @returns {{ cadence: string, amount: number, billed: number }}
 */
function shownOn(prices, sold, side) {
  const other = side === 'monthly' ? 'annually' : 'monthly';
  const cadence = [side, other, 'weekly', 'daily'].find((c) => sold.includes(c));

  return {
    cadence: cadence,
    amount: cadence === 'annually' ? Math.floor(prices.annually / 12) : prices[cadence],
    billed: prices[cadence],
  };
}

/**
 * Compose one subscription plan card model.
 * @param {object} product - catalog entry (type subscription)
 * @returns {object} plan view-model; a paid plan also carries `per` and `shown`
 */
function composePlan(product, catalog) {
  // Each cadence the product prices, as written; one it does not price stays absent, never 0
  const prices = {};
  for (const cadence of SUBSCRIPTION_CADENCES) {
    if (Object.hasOwn(product.prices || {}, cadence)) prices[cadence] = product.prices[cadence];
  }

  const sold = soldCadences(prices);
  const free = sold.length === 0;

  const plan = {
    id: product.id,
    name: product.name,
    tagline: product.tagline || null,
    popular: product.popular === true,
    free: free,
    url: product.url || (free ? '/signup' : null),
    trialDays: (product.trial && product.trial.days) || 0,
    prices: prices,
    features: composeFeatures(product, catalog),
  };

  if (free) return plan;

  // The unit the card's amount carries: a month for a monthly or annual price
  if (sold.includes('monthly') || sold.includes('annually')) {
    plan.per = 'month';
  } else {
    plan.per = sold.includes('weekly') ? 'week' : 'day';
  }

  plan.shown = {
    monthly: shownOn(prices, sold, 'monthly'),
    annually: shownOn(prices, sold, 'annually'),
  };

  return plan;
}

/**
 * A plan's rank in the catalog-order check: 0 for a free plan, else the cheapest
 * monthly equivalent across the cadences it sells.
 * @param {object} plan - a composed plan
 * @returns {number}
 */
function planRank(plan) {
  const sold = soldCadences(plan.prices);
  if (sold.length === 0) return 0;

  return Math.min(...sold.map((cadence) => plan.prices[cadence] / MONTHS_PER_CADENCE[cadence]));
}

/**
 * Compose the enterprise tier: the "talk to us" product, priced by
 * conversation instead of by card — no prices, no billing cadence, a contact
 * CTA. It never enters the plan grid or the comparison matrix.
 * @param {object} product - catalog entry flagged `enterprise: true`
 * @returns {object} enterprise view-model
 */
function composeEnterprise(product, catalog) {
  return {
    id: product.id,
    name: product.name,
    tagline: product.tagline || null,
    url: product.url || '/contact',
    features: composeFeatures(product, catalog),
  };
}

/**
 * Split each plan's features into the set common to ALL plans (rendered with
 * per-plan values) and the plan's extras (rendered under "Everything in
 * <previous>, and more").
 * @param {Array<object>} plans - composed plans
 */
function splitCommonFeatures(plans) {
  const withFeatures = plans.filter((plan) => plan.features.length > 0);
  const commonIds = withFeatures.length === plans.length && plans.length > 0
    ? plans[0].features
      .filter((feature) => plans.every((plan) => plan.features.some((f) => f.id === feature.id)))
      .map((feature) => feature.id)
    : [];

  for (const plan of plans) {
    plan.commonFeatures = plan.features.filter((feature) => commonIds.includes(feature.id));
    plan.extraFeatures = plan.features.filter((feature) => !commonIds.includes(feature.id));
  }
}

/**
 * Build the feature-comparison matrix: the union of plan features in first-
 * appearance order, with per-plan values. A plan that doesn't declare a
 * feature inherits the value from the closest EARLIER plan that does (tiers
 * accumulate) — null means genuinely not included.
 * @param {Array<object>} plans - composed plans
 * @returns {{ features: Array<object> }}
 */
function composeComparison(plans) {
  const features = [];
  const byId = new Map();

  for (const plan of plans) {
    for (const feature of plan.features) {
      if (byId.has(feature.id)) continue;
      const entry = {
        id: feature.id,
        name: feature.name,
        icon: feature.icon,
        definition: feature.definition,
        values: {},
      };
      byId.set(feature.id, entry);
      features.push(entry);
    }
  }

  for (const entry of features) {
    let inherited = null;
    for (const plan of plans) {
      const own = plan.features.find((feature) => feature.id === entry.id);
      if (own) inherited = own.value !== null ? own.value : true;
      entry.values[plan.id] = own ? (own.value !== null ? own.value : true) : inherited;
    }
  }

  return { features: features };
}

/**
 * The catalog a page may show: `hidden: true` is presentation-only, so
 * it drops here ONCE and every reader (the composer below, the `omega build`
 * empty-catalog warning) asks this one question.
 * @param {object} payment - resolved config `payment` section
 * @returns {Array<object>} the non-hidden products, in catalog order
 */
function visibleProducts(payment) {
  const catalog = payment && Array.isArray(payment.products) ? payment.products : [];
  return catalog.filter((product) => product.hidden !== true);
}

/**
 * Compose the pricing view-model from the shared payment section and the
 * features catalog.
 * @param {object} payment - resolved config `payment` section
 * @param {object} [features] - resolved config `features` catalog
 * @returns {object|null} { plans, oneTime, enterprise, billing, savingsPercent, trialDays, lowestPrice (the lowest paid plan's at-rest price, 0 when every plan is free), comparison } or null when the catalog is empty
 */
function composePricing(payment, features) {
  // Every lane below composes from what the page may show (a catalog of
  // nothing else renders the empty state)
  const products = visibleProducts(payment);
  if (products.length === 0) return null;

  // The one home of what a feature IS. A brand with products but no catalog
  // renders cards with no bullets rather than inventing copy for them.
  const catalog = (features && typeof features === 'object' && !Array.isArray(features)) ? features : {};

  // The enterprise tier is a product like any other, marked `enterprise: true`
  // — it leaves the grid so the cards stay peers of each other
  const enterpriseProduct = products.find((product) => product.enterprise === true);
  const enterprise = enterpriseProduct ? composeEnterprise(enterpriseProduct, catalog) : null;

  const plans = products
    .filter((product) => product.type === 'subscription' && product.enterprise !== true)
    .map((product) => composePlan(product, catalog));

  const oneTime = products
    .filter((product) => product.type === 'one-time' && product.enterprise !== true)
    .map((product) => ({
      id: product.id,
      name: product.name,
      tagline: product.tagline || null,
      price: product.prices.once,
      features: composeFeatures(product, catalog),
    }));

  // The comparison inherits feature values by catalog position (tiers
  // accumulate), so `payment.products` must be authored lowest tier first —
  // warn when prices are non-monotonic instead of silently composing a
  // wrong matrix.
  for (let i = 1; i < plans.length; i++) {
    if (planRank(plans[i]) < planRank(plans[i - 1])) {
      logger.warn(`payment.products lists "${plans[i].id}" after the pricier "${plans[i - 1].id}" — the comparison matrix inherits values by catalog order (lowest tier first); reorder the catalog.`);
    }
  }

  splitCommonFeatures(plans);

  // Billing toggle only exists when both cadences are actually purchasable
  const billing = {
    monthly: plans.some((plan) => plan.prices.monthly > 0),
    annually: plans.some((plan) => plan.prices.annually > 0),
  };

  // What a paid card shows at rest, before the visitor touches the toggle: the side the
  // page checks at load, annual wherever annual billing exists. The page's structured
  // data offers the lowest PAID one (a free tier is no offer), and 0 when every plan is free.
  const sideAtRest = billing.annually ? 'annually' : 'monthly';
  for (const plan of plans) {
    if (plan.free) {
      plan.billedAtRest = null;
      continue;
    }

    plan.billedAtRest = plan.shown[sideAtRest].cadence;
    plan.prices.atRest = plan.shown[sideAtRest].amount;
  }
  const paidAtRest = plans.filter((plan) => !plan.free).map((plan) => plan.prices.atRest);
  const lowestPrice = plans.length === 0 ? null : (paidAtRest.length > 0 ? Math.min(...paidAtRest) : 0);

  // Honest annual-savings badge: the best real discount across paid plans
  let savingsPercent = 0;
  for (const plan of plans) {
    if (plan.prices.monthly > 0 && plan.prices.annually > 0) {
      const percent = Math.round((1 - plan.prices.annually / (plan.prices.monthly * 12)) * 100);
      if (percent > savingsPercent) savingsPercent = percent;
    }
  }

  // The catalog's trial, as ONE number the page can speak. The copy it feeds is
  // UNIVERSAL ("every paid plan starts with a N-day free trial"), so it exists
  // only when every paid plan agrees; otherwise 0, and that copy renders nowhere.
  // `plan.trialDays` still states each plan's own truth.
  const paidPlans = plans.filter((plan) => !plan.free);
  const trialDays = paidPlans.length > 0 && paidPlans.every((plan) => plan.trialDays === paidPlans[0].trialDays)
    ? paidPlans[0].trialDays
    : 0;

  return {
    plans: plans,
    oneTime: oneTime,
    enterprise: enterprise,
    billing: billing,
    savingsPercent: savingsPercent,
    trialDays: trialDays,
    lowestPrice: lowestPrice,
    comparison: composeComparison(plans),
  };
}

module.exports = { composePricing, visibleProducts };
