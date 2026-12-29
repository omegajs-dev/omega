/**
 * Test: Push notification send
 * Sends a test push notification to a specific FCM token.
 * Requires TEST_EXTENDED_MODE=true and TEST_FCM_TOKEN env var.
 */

const assert = require('node:assert/strict');
const { test, emulator, assertSuccess } = require('@omega.js/backend/test');
test('Push notification send', { skip: !process.env.TEST_EXTENDED_MODE
  ? 'TEST_EXTENDED_MODE not set'
  : !process.env.TEST_FCM_TOKEN
    ? 'TEST_FCM_TOKEN env var not set'
    : false }, async () => {
  const { config } = await emulator();
  const http = (await emulator()).http.as('admin');
  const response = await http.post('omega/marketing/campaigns', {
    name: '[TEST] Push notification',
    subject: 'This is a test push notification from @omega.js/backend',
    type: 'push',
    test: true,
    sendAt: 'now',
    filters: { token: process.env.TEST_FCM_TOKEN },
  });

  assertSuccess(response, 'Should create and send push campaign');
  assert.ok(response.data.id, 'Should have campaign ID');
  assert.strictEqual(response.data.status, 'sent', 'Should be sent immediately');
  assert.ok(response.data.providers?.push, 'Should have push result');
  assert.strictEqual(response.data.providers.push.sent, 1, 'Should have sent to 1 token');
});
