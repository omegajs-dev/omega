/**
 * Test: Send feedback + plain template emails
 * Quick visual test — sends one of each to verify rendering.
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess } = require('@omega.js/backend/test');
describe('Feedback + plain template send', { skip: !process.env.TEST_EXTENDED_MODE ? 'TEST_EXTENDED_MODE not set' : false }, () => {
  test('feedback-template', async () => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/emails', {
      subject: '[TEST] Feedback template',
      to: `_test-email-send@${config.domain}`,
      template: 'feedback',
      sender: 'hello',
      copy: false,
      data: { signoff: { type: 'personal' } },
    });

    assertSuccess(response, 'Should send feedback email');
    assert.strictEqual(response.data.status, 'sent', 'Status should be sent');
  });

  test('plain-template-with-markdown', async () => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/emails', {
      subject: '[TEST] Plain template with markdown',
      to: `_test-email-send@${config.domain}`,
      template: 'plain',
      sender: 'hello',
      copy: false,
      data: {
        content: {
          message: '# Quick Update\n\nHey Ian,\n\nJust wanted to let you know that your **account settings** have been updated successfully.\n\nHere is what changed:\n\n- Email notifications: **enabled**\n- Two-factor auth: **enabled**\n- API key: [regenerated](https://example.com/account)\n\nIf you didn\'t make these changes, please [contact support](https://example.com/support) immediately.\n\nThanks!',
        },
        signoff: { type: 'personal' },
      },
    });

    assertSuccess(response, 'Should send plain email');
    assert.strictEqual(response.data.status, 'sent', 'Status should be sent');
  });
});
