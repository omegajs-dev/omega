/**
 * Test: Single marketing campaign send
 * Verifies the full marketing pipeline end-to-end: prepare → render → audience → SendGrid Single Send.
 * Sends to test_admin segment only.
 */

const assert = require('node:assert/strict');
const { test, emulator, assertSuccess } = require('@omega.js/backend/test');
test('Marketing campaign send', { skip: !process.env.TEST_EXTENDED_MODE ? 'TEST_EXTENDED_MODE not set' : false }, async () => {
  const http = (await emulator()).http.as('admin');
  const response = await http.post('omega/marketing/campaign', {
    name: '[TEST] Summer Sale: Free Users',
    subject: 'Summer Sale: {discount.percent}% Off Your First Month!',
    preheader: 'Limited time offer: upgrade to Premium today',
    template: 'card',
    data: {
      content: {
        title: 'Summer Sale!',
        message: [
          'You\'ve been using **{brand.name}** on our free plan, and we think you\'ll love what\'s on the other side.',
          '',
          'For a limited time, upgrade to Premium and get **{discount.percent}% off** your first month.',
          '',
          'Use code **{discount.code}** at checkout.',
        ].join('\n'),
        button: { text: 'Upgrade Now →', url: '{brand.url}/pricing' },
        discountCode: 'UPGRADE15',
      },
    },
    test: true,
    sendAt: 'now',
  });

  assertSuccess(response, 'Should create and schedule campaign');
  assert.ok(response.data.id, 'Should have campaign ID');

  const sg = response.data?.providers?.campaigns;
  assert.ok(sg, 'Should have campaigns result');
  assert.strictEqual(sg.success, true, 'Campaigns (SendGrid) should succeed');
  assert.ok(sg.id, 'Should have Single Send ID');
  assert.strictEqual(sg.scheduled, true, 'Should be scheduled');
});
