/**
 * Ensure the TikTok Pixel EXISTS on `analytics.providers.tiktok.accountId` (the
 * advertiser account) and has an Events API access token, TIKTOK_ACCESS_TOKEN,
 * the one token both the create and @omega.js/backend use.
 *
 * SCAFFOLD: no brand carries the token yet, so the create path has never run
 * against the live API. lib/tiktok-api.js holds the call shapes.
 */
const { ensurePixelToken } = require('../lib/pixel-token.js');
const { provisionPixel } = require('../lib/pixel-provision.js');
const { TIKTOK_PIXEL } = require('../lib/pixel-specs.js');

module.exports = async function ensureTikTokPixel(context) {
  const ended = await provisionPixel(context, TIKTOK_PIXEL);

  return ended || ensurePixelToken(context, TIKTOK_PIXEL);
};
