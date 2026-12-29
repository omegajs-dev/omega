/**
 * Ensure PayPal catalog products and billing plans exist for all paid
 * products.
 *
 * A product resolves by its config productId, else by exact name in the catalog,
 * else it is created, and its id is written back into omega.json5. The active plans
 * of a legacy product (product.paypal.legacyProductIds) are turned off last, so no
 * new subscription lands on it.
 *
 * In sandbox mode the ensured products are the payments-QA fixtures, so the
 * step closes with the sandbox-buyer reminder (see below).
 */
const chalk = require('chalk').default;
const { moneyText, paypalIntervalFor, toUnitAmount } = require('@omega.js/config');
const { upperFirst } = require('@omega.js/client/modules/text-case.js');
const { change } = require('../../../lib/change.js');
const { ensureProducts, notOnSale, paidProducts, productDisplayName, productImage } = require('../lib/payment-utils.js');

// PayPal Developer Dashboard → Sandbox → Accounts (the only surface that mints
// a sandbox buyer) and the drive runbook that documents the hoops
const SANDBOX_ACCOUNTS_URL = 'https://developer.paypal.com/dashboard/accounts';
const SANDBOX_QA_RUNBOOK = '@omega.js/manager/docs/backend/paypal-sandbox-qa.md';

/**
 * Build desired catalog-product details from brand/product config
 */
function buildProductDetails(brandConfig, product) {
  return {
    name: productDisplayName(brandConfig, product),
    description: (product.description || brandConfig.brand.description || '').slice(0, 256),
    imageUrl: productImage(brandConfig),
    homeUrl: brandConfig.brand.url,
  };
}

/**
 * Diff a PayPal catalog product against desired and return the fields to
 * replace, by PayPal's own names. Images are only managed when
 * brand.images.brandmark is configured.
 */
function getProductUpdates(paypalProduct, desired) {
  const updates = {};

  if (paypalProduct.name !== desired.name) {
    updates.name = desired.name;
  }
  if ((paypalProduct.description || '') !== desired.description) {
    updates.description = desired.description;
  }
  if (desired.imageUrl && paypalProduct.image_url !== desired.imageUrl) {
    updates.image_url = desired.imageUrl;
  }
  if (paypalProduct.home_url !== desired.homeUrl) {
    updates.home_url = desired.homeUrl;
  }

  return Object.keys(updates).length > 0 ? updates : null;
}

/**
 * The cycle a plan bills on, past any trial
 */
function regularCycle(plan) {
  return plan.billing_cycles?.find((c) => c.tenure_type === 'REGULAR');
}

/**
 * Check if a plan bills the expected amount in the brand's currency, with the expected trial.
 *
 * `expectedTrialDays` carries the twin dimension: a positive value matches the
 * trial twin (a TRIAL cycle of exactly that many days ahead of the REGULAR
 * one), 0 matches the skip-trial twin (a REGULAR cycle and nothing else), so
 * neither twin ever matches the other's row.
 */
function isPlanMatch(plan, { unitAmount, currency }, expectedTrialDays) {
  const price = regularCycle(plan).pricing_scheme?.fixed_price;
  if (price?.currency_code !== currency || toUnitAmount(price.value, currency) !== unitAmount) {
    return false;
  }

  const trialCycle = plan.billing_cycles.find((c) => c.tenure_type === 'TRIAL');
  return expectedTrialDays > 0
    ? trialCycle?.total_cycles === expectedTrialDays
    : !trialCycle;
}

/**
 * Ensure billing plans on a PayPal product match config: missing ones created,
 * duplicates and stale ones turned off. A stale plan goes first and the ones that take
 * its place after it, inside one change: refused, no new one is made.
 *
 * A product with trial days carries TWIN plans per paid interval, one with the
 * TRIAL cycle and one without: PayPal puts a trial on the PLAN, never on the
 * subscribe call, so a buyer not owed one needs a plan with no free cycle. The
 * backend picks the twin by the interval, amount, currency and trial matched here.
 */
async function ensurePlans(context, product, paypalId) {
  const { brandConfig, paypalApi: api } = context;

  if (product.type !== 'subscription') {
    console.log(`        ${chalk.dim('⊘ One-time: no plans needed (Orders API)')}`);
    return;
  }

  // A dry run that would make the product has no plan to read
  const activePlans = (paypalId ? await api.listPlansForProduct(paypalId) : []).filter((plan) => plan.status === 'ACTIVE');
  const displayName = productDisplayName(brandConfig, product);
  const { currency } = brandConfig.payment;
  const trialDays = product.trial?.days || 0;

  // The twins to ensure, in dashboard order: with a trial cycle, then without
  const twins = trialDays > 0 ? [trialDays, 0] : [0];

  // Only a twinned product has plans to tell apart
  const isSkipTrialTwin = (twinTrialDays) => trialDays > 0 && twinTrialDays === 0;
  const twinLabel = (twinTrialDays) => {
    if (trialDays === 0) {
      return '';
    }
    return isSkipTrialTwin(twinTrialDays) ? ' (no trial)' : ' (trial)';
  };

  for (const [interval, unitAmount] of Object.entries(product.unitAmount)) {
    if (!unitAmount) {
      continue;
    }

    const amount = moneyText(unitAmount, currency);
    const intervalUnit = paypalIntervalFor(interval);

    // Every active plan on this interval, split ONCE across the twins: a keeper
    // per twin, its extra matches are duplicates, and what no twin claims is
    // stale (splitting per twin instead would read one twin as the other's
    // stale plan and deactivate it every run)
    const intervalPlans = activePlans.filter((plan) => regularCycle(plan)?.frequency?.interval_unit === intervalUnit);

    const claimed = new Set();
    const duplicates = [];
    const missing = [];

    for (const twinTrialDays of twins) {
      const matches = intervalPlans.filter((plan) => isPlanMatch(plan, { unitAmount, currency }, twinTrialDays));

      for (const plan of matches) {
        claimed.add(plan);
      }

      if (matches.length === 0) {
        missing.push(twinTrialDays);
        continue;
      }

      console.log(`        ${chalk.green('✓')} ${interval}${twinLabel(twinTrialDays)}: ${amount} ${chalk.dim(matches[0].id)}`);
      duplicates.push(...matches.slice(1));
    }

    const stale = intervalPlans.filter((plan) => !claimed.has(plan));
    const wanted = missing.map((twinTrialDays) => ({
      productId: paypalId,
      name: `${displayName} (${upperFirst(interval)}${isSkipTrialTwin(twinTrialDays) ? ', no trial' : ''})`,
      interval,
      unitAmount,
      currency,
      trialDays: twinTrialDays,
    }));
    const replaces = stale.length > 0 && wanted.length > 0;

    for (const plan of replaces ? duplicates : [...duplicates, ...stale]) {
      await change(context, {
        what: `turn off the plan ${plan.id} (${interval}) of "${displayName}"`,
        write: () => api.deactivatePlan(plan.id),
      });
    }

    if (replaces) {
      await change(context, {
        what: `replace the plan ${stale.map(({ id }) => id).join(' and ')} by ${amount} (${interval}) of "${displayName}"`,
        help: notOnSale(`"${displayName}" (${interval})`),
        write: async () => {
          for (const plan of stale) {
            await api.deactivatePlan(plan.id);
          }
          for (const plan of wanted) {
            await api.createPlan(plan);
          }
        },
      });
      continue;
    }

    for (const plan of wanted) {
      await change(context, {
        what: `create the ${amount} plan "${plan.name}"`,
        help: notOnSale(`"${plan.name}"`),
        write: () => api.createPlan(plan),
      });
    }
  }
}

/**
 * Turn off the active plans of legacy PayPal products (product.paypal.legacyProductIds):
 * no new subscription can land on them, and existing subscribers keep theirs. They stay on
 * while anything before them in this step was refused, so a brand always has a plan to sell.
 */
async function deactivateLegacyPlans(context) {
  const { brandConfig, paypalApi: api, changes } = context;
  const legacyIds = new Set(paidProducts(brandConfig).flatMap((product) => product.paypal?.legacyProductIds || []));

  if (legacyIds.size === 0) {
    return;
  }

  if (changes.some(({ status }) => status === 'failed')) {
    console.log(`      ${chalk.dim('⊘ The plans of the legacy products stay on until every product and plan above is in place')}`);
    return;
  }

  console.log(`      ${chalk.dim('Legacy PayPal products:')}`);

  for (const legacyProductId of legacyIds) {
    const plans = await api.listPlansForProduct(legacyProductId);
    const activePlans = plans.filter((p) => p.status === 'ACTIVE');

    if (activePlans.length === 0) {
      console.log(`        ${chalk.green('✓')} ${chalk.dim(legacyProductId)}: no active plans`);
      continue;
    }

    for (const plan of activePlans) {
      await change(context, {
        what: `turn off the plan "${plan.name}" (${plan.id}) of the legacy product ${legacyProductId}`,
        write: () => api.deactivatePlan(plan.id),
      });
    }
  }
}

/**
 * Sandbox only: the fixtures just ensured can be bought only by a sandbox
 * BUYER account, and PayPal exposes no API to mint one (the
 * app-credential token carries no sandbox-account scope), so the
 * walk reminds the operator instead of precreating it. Live runs say nothing.
 */
function remindSandboxBuyer(api) {
  if (api.getAccountInfo().environment !== 'sandbox') {
    return;
  }

  console.log(`      ${chalk.yellow('⚠')} Sandbox: buying the QA fixture (proof-press) through guest checkout needs a sandbox BUYER account (no API mints one)`);
  console.log(`      ${chalk.dim('→')} Sandbox → Accounts: ${chalk.cyan(SANDBOX_ACCOUNTS_URL)} ${chalk.dim(`· runbook: ${SANDBOX_QA_RUNBOOK}`)}`);
}

module.exports = async function ensurePayPalProducts(context) {
  const { brandConfig, paypalApi: api } = context;

  if (!api) {
    console.log(`      ${chalk.dim('⊘ PayPal not configured')}`);
    return;
  }

  let catalog = null; // Lazy-listed only when a product has no configured ID

  /** The PayPal product's id: config's, else the catalog's by exact name. */
  async function resolveId(product) {
    if (product.paypal?.productId) {
      return product.paypal.productId;
    }

    catalog = catalog || await api.listProducts();
    const match = catalog.find((p) => p.name === productDisplayName(brandConfig, product));
    if (match) {
      console.log(`        ${chalk.green('✓')} Matched existing product by name: ${chalk.dim(match.id)}`);
    }
    return match?.id;
  }

  await ensureProducts(context, {
    provider: 'paypal',
    find: async (product) => {
      const id = await resolveId(product);
      if (!id) {
        return null;
      }

      // The catalog list is summarized, so a match is read whole before it is compared
      const live = await api.getProduct(id);
      return { id: live.id, updates: getProductUpdates(live, buildProductDetails(brandConfig, product)) };
    },
    make: (product) => api.createProduct({
      ...buildProductDetails(brandConfig, product),
      type: product.type === 'subscription' ? 'SERVICE' : 'DIGITAL',
    }),
    // PayPal's product update is JSON Patch
    correct: (id, updates) => api.updateProduct(id, Object.entries(updates)
      .map(([field, value]) => ({ op: 'replace', path: `/${field}`, value }))),
    prices: (product, id) => ensurePlans(context, product, id),
  });

  await deactivateLegacyPlans(context);

  // The fixtures exist; a sandbox drive still needs a buyer
  remindSandboxBuyer(api);
};
