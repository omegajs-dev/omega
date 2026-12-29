/**
 * Payment-amounts migration: every stored amount of the three payment collections TARGETS
 * names becomes a whole number in the smallest unit of its currency, with that currency
 * beside it. An account's own amounts are the `users` migration's, which converts that
 * record whole.
 *
 * No schema validation on purpose: the payment pipelines own these shapes, and this
 * migration touches the amounts alone.
 */
const { runMigrations } = require('../lib/migration-runner.js');
const { createUnitAmountFix } = require('../lib/unit-amount.js');

const ORDER_CURRENCY = 'unified.payment.currency';

// A code comes off the price of its order, so it is in that one's currency. A dispute's
// `match.amountRefunded` was a whole number from the start, and stays. An alert's amount
// stands as Chargeblast sent it, 128.44000001 for 128.44.
const TARGETS = [
  {
    collection: 'payments-orders',
    moves: [
      { legacy: 'unified.payment.price', current: 'unified.payment.unitAmount', currency: ORDER_CURRENCY },
      { legacy: 'unified.payment.refund.amount', current: 'unified.payment.refund.unitAmount', currency: 'unified.payment.refund.currency' },
      { legacy: 'requests.refund.amount', current: 'requests.refund.unitAmount', currency: 'requests.refund.currency' },
      { legacy: 'discount.amount', current: 'discount.unitAmount', currency: ORDER_CURRENCY },
      { legacy: 'requests.winback.discount.amount', current: 'requests.winback.discount.unitAmount', currency: ORDER_CURRENCY },
    ],
  },
  { collection: 'payments-intents', moves: [{ legacy: 'discount.amount', current: 'discount.unitAmount', currency: 'currency' }] },
  { collection: 'payments-disputes', moves: [{ legacy: 'alert.amount', current: 'alert.unitAmount', currency: 'alert.currency', isFloating: true }] },
];

/**
 * Payment-amounts migration handler.
 *
 * @param {Object} context - Handler context
 * @returns {Object} Migration results, one stats block per collection
 */
module.exports = async function ensurePaymentAmounts(context) {
  const migrations = TARGETS.map(({ collection, moves }) => ({ collection, fixes: [createUnitAmountFix(moves)] }));

  // Each of these collections has other migrations in the same walk
  return runMigrations(context, migrations, { prefix: 'payment-amounts:' });
};
