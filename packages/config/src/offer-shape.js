/**
 * offer-shape.js: the save offer (`payment.winback`) takes a percentage or an amount off,
 * and one file names one of the two. Between files the stronger one wins with its shape.
 * What the offer comes to is winback.js. This file loads no schema, so the validator and
 * the loader both read it.
 */

const { isPlainObject } = require('./merge.js');

const OFFER_SHAPES = ['percent', 'unitAmount'];

// The one refusal of a file that names both
const TWO_SHAPES_ERROR = 'config.payment.winback sets both percent and unitAmount: a save offer is one shape or the other, never both';

// The shapes a `payment.winback` names. A `null` empties one, and names none
function namedShapes(winback) {
  return OFFER_SHAPES.filter((shape) => (winback?.[shape] ?? null) !== null);
}

/**
 * Whether a save offer names both shapes, which would leave a payment service to pick.
 * @param {*} winback - A `payment.winback`, of one file or resolved.
 * @returns {boolean}
 */
function hasTwoShapes(winback) {
  return namedShapes(winback).length > 1;
}

/**
 * One config layer whose save offer empties the shape it does not name, in each of its
 * targets too: a merge goes key by key, and would leave a weaker layer's number beside it.
 * A layer that names both, or none, is left as written.
 *
 * @param {object|null} layer - One parsed file, or one `targets` entry of it.
 * @returns {object|null} A copy; the layer itself when it is no object.
 */
function withOneShape(layer) {
  if (!isPlainObject(layer)) return layer;

  const { payment, targets } = layer;
  const named = namedShapes(payment?.winback);
  const emptied = named.length === 1 && OFFER_SHAPES.find((shape) => shape !== named[0]);

  return {
    ...layer,
    ...(emptied ? { payment: { ...payment, winback: { ...payment.winback, [emptied]: null } } } : {}),
    ...(isPlainObject(targets) ? { targets: Object.fromEntries(Object.entries(targets).map(([name, entry]) => [name, withOneShape(entry)])) } : {}),
  };
}

module.exports = { TWO_SHAPES_ERROR, hasTwoShapes, withOneShape };
