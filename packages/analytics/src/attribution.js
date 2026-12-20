/**
 * The campaign URL parameters, the ONE list every surface reads: the utm tags
 * and the ad-platform click ids the landing capture stores on a touch, and the
 * GA4 campaign params the utm tags map to (docs/shared/analytics.md).
 */

// The utm tags, as the landing URL carries them
const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];

// The ad platforms' click ids, as the landing URL carries them
const CLICK_ID_KEYS = ['fbclid', 'gclid', 'gbraid', 'wbraid', 'ttclid', 'msclkid', 'twclid'];

// GA4's campaign param, to the utm key it is captured under: the key without `utm_`
const CAMPAIGN_PARAMS = Object.fromEntries(UTM_KEYS.map((key) => [key.replace(/^utm_/, ''), key]));

/**
 * The GA4 campaign params a touch's utm tags give.
 * @param {object} [tags] - A touch's `tags` ({ utm_source: 'meta', ... }).
 * @returns {object} Each GA4 param whose utm tag has a value, mapped to it.
 */
function campaignParams(tags = {}) {
  return Object.fromEntries(Object.entries(CAMPAIGN_PARAMS)
    .map(([param, key]) => [param, tags[key]])
    .filter(([, value]) => !!value));
}

module.exports = { UTM_KEYS, CLICK_ID_KEYS, CAMPAIGN_PARAMS, campaignParams };
