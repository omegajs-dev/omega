/**
 * Ensure the Meta Pixel EXISTS and has a Conversions API access token.
 *
 * META_ACCESS_TOKEN is one system-user token for both jobs: the create here and
 * @omega.js/backend's conversions sender. `analytics.providers.meta: false`
 * turns the whole thing off.
 */
const { ensurePixelToken } = require('../lib/pixel-token.js');
const { provisionPixel } = require('../lib/pixel-provision.js');
const { META_PIXEL } = require('../lib/pixel-specs.js');

module.exports = async function ensureMetaPixel(context) {
  const ended = await provisionPixel(context, META_PIXEL);

  return ended || ensurePixelToken(context, META_PIXEL);
};
