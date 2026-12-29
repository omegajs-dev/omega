/**
 * The `payments` ctx extra of the backend `emulator` layer: product metadata
 * precomputed from the brand config, the one source every product-aware case
 * reads (`payments.products[id].*`) instead of recomputing it per case.
 */

const { INTERVAL_PER_CADENCE } = require('@omega.js/config');

/**
 * Each product's stripeProductId, frequency, interval and unitAmount, resolved from config.
 * @param {object} config - The test config (`payment.products`)
 * @returns {{ stripeProductIds: object, products: object }} Both keyed by product id
 */
function paymentsMeta(config) {
  const products = config.payment?.products || [];
  const stripeProductIds = Object.fromEntries(
    products.map((p) => [p.id, p.stripe?.productId || `_test_${p.id}`])
  );
  const productMeta = Object.fromEntries(
    products.map((p) => {
      const freq = p.unitAmount ? Object.keys(p.unitAmount)[0] : null;
      return [p.id, {
        id: p.id,
        name: p.name,
        type: p.type,
        stripeProductId: p.stripe?.productId || `_test_${p.id}`,
        frequency: freq,
        interval: INTERVAL_PER_CADENCE[freq] || null,
        unitAmount: freq ? p.unitAmount[freq] : 0,
        trial: p.trial || null,
      }];
    })
  );

  return { stripeProductIds, products: productMeta };
}

module.exports = { paymentsMeta };
