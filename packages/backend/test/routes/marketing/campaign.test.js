/**
 * Test: POST /marketing/campaign: Send a marketing campaign (Single Send)
 *
 * Normal mode: creates campaign doc in Firestore, verifies structure
 * Extended mode (TEST_EXTENDED_MODE=true): sends a real test campaign via SendGrid/Beehiiv
 *   targeting the test_admin segment (hello@itwcreativeworks.com only)
 */
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');

describe('Marketing campaign (POST create + send)', () => {
  const state = {};

  test('send-test-campaign', { skip: !process.env.TEST_EXTENDED_MODE
    ? 'TEST_EXTENDED_MODE not set (real provider send)'
    : false }, async (t) => {
    const http = (await emulator()).http.as('admin');
    t.after(async () => {
      if (state.campaignId) {
        console.log(`Campaign ID: ${state.campaignId}`);
      }
      if (state.sendgridId) {
        console.log(`SendGrid Single Send ID: ${state.sendgridId}`);
      }
    });

    const response = await http.post('omega/marketing/campaign', {
      name: '@omega.js/backend Test Campaign',
      subject: 'Test Marketing Email',
      template: 'card',
      data: {
        content: {
          title: 'Test Marketing Email',
          message: 'This is a **test marketing email** sent from the @omega.js/backend test suite.\n\nIf you received this, the SendGrid Single Send pipeline is working correctly.',
          button: { text: 'Visit Dashboard →', url: '{brand.url}' },
        },
      },
      test: true,
      sendAt: 'now',
    });

    assertSuccess(response, 'Campaign creation should succeed');
    assert.notStrictEqual(response.data.id, undefined, 'Response should contain campaign ID');
    assert.notStrictEqual(response.data.providers, undefined, 'Response should contain provider results');

    const providers = response.data.providers || {};

    console.log('Campaign results:', JSON.stringify(providers, null, 2));

    if (providers.campaigns) {
      state.sendgridId = providers.campaigns.id;

      assert.strictEqual(response.data.providers.campaigns.success, true, `SendGrid should succeed. Error: ${providers.campaigns.error || 'none'}`);
    }

    if (providers.newsletter) {
      assert.notStrictEqual(response.data.providers.newsletter, undefined, 'Should have Beehiiv result');
    }

    state.campaignId = response.data.id;
  });

  test('create-future-campaign-is-pending', async () => {
    const { firestore } = await emulator();
    const http = (await emulator()).http.as('admin');
    // Future sendAt → campaign is saved as 'pending' for cron pickup, not sent immediately
    const futureDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

    const response = await http.post('omega/marketing/campaign', {
      name: 'Future Campaign',
      subject: 'Future Subject',
      content: 'Future content',
      test: true,
      sendAt: futureDate,
    });

    assertSuccess(response, 'Future campaign creation should succeed');
    assert.notStrictEqual(response.data.id, undefined, 'Response should contain campaign ID');
    assert.strictEqual(response.data.status, 'pending', 'Future campaign should be pending');

    const doc = await firestore.get(`marketing-campaigns/${response.data.id}`);
    assert.ok(doc, 'Campaign doc should exist in Firestore');
    assert.strictEqual(doc.status, 'pending', 'Firestore doc status should be pending');
    assert.strictEqual(doc.settings.name, 'Future Campaign', 'Name should match input');
    assert.strictEqual(response.data.providers, null, 'Future campaign should not have provider results');
  });

  test('captured-push-campaign-is-sent', { skip: process.env.TEST_EXTENDED_MODE
    ? 'TEST_EXTENDED_MODE sends for real'
    : false }, async () => {
    const { firestore, http } = await emulator();
    const owner = 'campaign-route-push-owner';

    for (const token of ['campaign-route-push-a', 'campaign-route-push-b']) {
      await firestore.set(`notifications/${token}`, { token, owner, tags: [] });
    }

    const response = await http.as('admin').post('omega/marketing/campaign', {
      name: 'Captured Push Campaign',
      subject: 'The emulator captures it',
      type: 'push',
      sendAt: 'now',
      filters: { owner },
    });

    assertSuccess(response, 'Push campaign creation should succeed');

    const doc = await firestore.get(`marketing-campaigns/${response.data.id}`);

    assert.strictEqual(doc.results.push.captured, 2, 'Each of the owner\'s tokens is captured');
    assert.strictEqual(doc.status, 'sent', 'A captured push campaign is a success');
  });

  test('push-campaign-that-reached-nobody-is-failed', async () => {
    const { firestore, http } = await emulator();
    const response = await http.as('admin').post('omega/marketing/campaign', {
      name: 'Push Campaign To Nobody',
      subject: 'Its owner has no token',
      type: 'push',
      sendAt: 'now',
      filters: { owner: 'campaign-route-push-no-token-owner' },
    });

    assertSuccess(response, 'Push campaign creation should succeed');

    const doc = await firestore.get(`marketing-campaigns/${response.data.id}`);

    assert.strictEqual(doc.status, 'failed', 'The stored campaign is failed');
    assert.strictEqual(response.data.status, 'failed', 'and the answer says the same');
  });

  test('campaign-rejects-raw-content-html', async () => {
    const http = (await emulator()).http.as('admin');
    // The raw-HTML passthrough is internal-caller only: an admin (or the MCP
    // create_campaign tool it fronts) must not bypass the escaped lane.
    const response = await http.post('omega/marketing/campaign', {
      name: 'Raw HTML Campaign',
      subject: 'Should fail',
      test: true,
      data: { content: { html: '<img src=x onerror="alert(1)">' } },
    });

    assertError(response, 400, 'data.content.html should be rejected with a 400');
  });

  test('campaign-doc-cannot-carry-caller-content-html', async () => {
    const { firestore } = await emulator();
    const http = (await emulator()).http.as('admin');
    // The cron sender reads contentHtml / data.content.html AHEAD of the escaped
    // renderer, so neither may land in the stored doc from a caller: the schema
    // strips the undeclared top-level contentHtml, and the handler's
    // internalOnlyFieldFault() rejects data.content.html outright.
    const futureDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

    const response = await http.post('omega/marketing/campaign', {
      name: 'Raw HTML Persistence Probe',
      subject: 'Probe',
      contentHtml: '<img src=x onerror=alert(1)>',
      test: true,
      sendAt: futureDate,
    });

    assertSuccess(response, 'A campaign carrying only the stripped field should still create');

    const doc = await firestore.get(`marketing-campaigns/${response.data.id}`);

    assert.ok(doc, 'Campaign doc should exist in Firestore');
    assert.strictEqual(doc.settings.contentHtml, undefined, 'Caller-supplied contentHtml persisted into the stored campaign doc');
    assert.ok(!JSON.stringify(doc).includes('onerror'), 'Raw HTML payload persisted into the stored campaign doc');
  });

  test('campaign-requires-admin', async () => {
    const http = (await emulator()).http.as('user');
    const response = await http.post('omega/marketing/campaign', {
      name: 'Unauthorized Campaign',
      subject: 'Should fail',
      content: 'Should fail',
    });

    assertError(response, 403, 'Non-admin should get 403');
  });

  test('campaign-requires-auth', async () => {
    const { http } = await emulator();
    const response = await http.post('omega/marketing/campaign', {
      name: 'Unauthenticated Campaign',
      subject: 'Should fail',
      content: 'Should fail',
    });

    assertError(response, 401, 'Unauthenticated should get 401');
  });
});
