/**
 * Report the desired Stripe Radar rules.
 *
 * Stripe has no Radar rules API (Dashboard-only), so this follows the
 * no-API manual-action pattern (the search service's ga-link): print the desired
 * rules + the Dashboard deep-link, confirm interactively, and stay warned
 * until confirmed. A confirmation nothing can re-check is the one kind of
 * reconcile flag config keeps: it lands at
 * `payment.providers.stripe.radarConfirmed`. Rules come from
 * payment.providers.stripe.radar — manager defaults with per-brand
 * override. Cannot mutate by construction.
 */
const chalk = require('chalk').default;
const { confirm, pressEnterToOpen } = require('@omega.js/devkit/prompt');
const { writeBrandConfig } = require('../../../lib/config-write.js');
const { canPrompt } = require('../../../lib/run-gates.js');

const CONFIG_PATH = 'payment.providers.stripe.radarConfirmed';

module.exports = async function ensureStripeRadar(context) {
  const { brandConfig, stripeApi: api, serviceData, options = {} } = context;

  if (!api) {
    console.log(`      ${chalk.dim('⊘ Stripe not configured')}`);
    return {};
  }

  const desiredRules = brandConfig.payment?.providers?.stripe?.radar || [];
  if (desiredRules.length === 0) {
    console.log(`      ${chalk.dim('⊘ No Radar rules configured')}`);
    return {};
  }

  if (brandConfig.payment?.providers?.stripe?.radarConfirmed === true) {
    console.log(`      ${chalk.green('✓')} Radar rules confirmed (${desiredRules.length} rules)`);
    return {};
  }

  const radarUrl = serviceData.stripeAccountId
    ? `https://dashboard.stripe.com/${serviceData.stripeAccountId}/radar/rules`
    : 'https://dashboard.stripe.com/radar/rules';

  console.log(`      ${chalk.yellow('⚠')} Stripe has no Radar rules API: add these in the Dashboard:`);
  console.log('');
  for (const rule of desiredRules) {
    const actionColor = rule.action === 'block' ? chalk.red
      : rule.action === 'review' ? chalk.yellow
      : chalk.cyan;
    console.log(`        ${actionColor(rule.action.padEnd(24))} ${chalk.dim(rule.predicate)}`);
    if (rule.description) {
      console.log(`        ${' '.repeat(24)} ${chalk.dim(`↳ ${rule.description}`)}`);
    }
  }
  console.log('');

  if (canPrompt(options)) {
    await pressEnterToOpen(radarUrl, 'the Stripe Radar rules page', { env: options.env });
    const done = await confirm({ message: 'Radar rules added in the Dashboard?', default: false, doneByHand: true, env: options.env });
    if (done) {
      writeBrandConfig(context, { [CONFIG_PATH]: true });
      console.log(`      ${chalk.green('✓')} Radar rules confirmed (${desiredRules.length} rules)`);
      return {};
    }
  } else {
    console.log(`      ${chalk.dim('→')} Radar rules: ${chalk.cyan(radarUrl)}`);
    console.log(`      ${chalk.dim('→')} (rerun in an interactive terminal to confirm)`);
  }

  return {
    status: 'warned',
    reason: 'Radar rules not confirmed: add them in the Stripe Dashboard',
    output: { stripeRadar: { rules: desiredRules.length, radarUrl } },
  };
};
