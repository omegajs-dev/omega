/**
 * The ONE way a provider library names its record on a read that fails on what
 * the provider sent (a billing unit the cadence tables lack): the message leads
 * with the provider's registry name, the resource and its id, and the original
 * error rides along as `cause` (docs/backend/payment-system.md).
 */

const registry = require('./providers/index.js');

/**
 * Run a read, naming the provider's record on its failure
 *
 * @param {object} resource
 * @param {string} resource.provider - The provider id, a registry row
 * @param {string} resource.resourceType - What the record is (e.g. 'subscription', 'plan')
 * @param {string} resource.resourceId - The record's id at the provider
 * @param {Function} read - The read to run
 * @returns {*} What `read` returns
 * @throws {Error} `<name> <resourceType> "<resourceId>": <message>`, the read's error as `cause`
 */
function namingResource({ provider, resourceType, resourceId }, read) {
  try {
    return read();
  } catch (e) {
    throw new Error(`${registry.paymentProvider(provider).name} ${resourceType} "${resourceId}": ${e.message}`, { cause: e });
  }
}

module.exports = namingResource;
