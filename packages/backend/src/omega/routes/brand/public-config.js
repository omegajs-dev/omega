/**
 * The public config of a brand: what GET /brand and POST /special/electron-client
 * answer to anybody, and what the blog job and the newsletter generator describe
 * the brand to the article engine with.
 */
const { clientConfig } = require('@omega.js/config');

/**
 * What anybody may read of a brand, by the one list that cuts a page's config: what
 * stays out of a page stays out of an answer too (docs/shared/config.md § The browser subset).
 * @param {object} config - The backend's resolved config
 * @returns {{ brand: object, connections: object, payment: object, cloud: object }}
 */
function buildPublicConfig(config) {
  const { brand = {}, connections = {}, payment = {}, cloud = {} } = clientConfig(config);

  return { brand, connections, payment, cloud };
}

module.exports = { buildPublicConfig };
