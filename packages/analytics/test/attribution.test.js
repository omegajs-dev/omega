/**
 * The campaign URL parameters' one home: the utm list, the click-id list, the GA4
 * campaign params derived from the utm list, and the GA4 fields a touch's tags give.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { UTM_KEYS, CLICK_ID_KEYS, CAMPAIGN_PARAMS, campaignParams } = require('../src/attribution.js');
const google = require('../src/adapters/google.js');

describe('attribution', () => {
  test('the utm list and the click-id list are the captured parameters, in order', () => {
    assert.deepStrictEqual(UTM_KEYS, ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content']);
    assert.deepStrictEqual(CLICK_ID_KEYS, ['fbclid', 'gclid', 'gbraid', 'wbraid', 'ttclid', 'msclkid', 'twclid']);
  });

  test('each GA4 campaign param names the utm key it is captured under', () => {
    assert.deepStrictEqual(CAMPAIGN_PARAMS, { source: 'utm_source', medium: 'utm_medium', campaign: 'utm_campaign', term: 'utm_term', content: 'utm_content' });
  });

  test('campaignParams gives each GA4 param whose utm tag has a value', () => {
    assert.deepStrictEqual(campaignParams({ utm_source: 'meta', utm_campaign: 'launch', utm_term: '' }), { source: 'meta', campaign: 'launch' });
    assert.deepStrictEqual(campaignParams({}), {});
  });

  test('the GA4 adapter lifts the campaign id, every campaign param and the gclid', () => {
    assert.deepStrictEqual([...google.ATTRIBUTION_PARAMS].sort(), ['campaign', 'campaign_id', 'content', 'gclid', 'medium', 'source', 'term']);
  });
});
