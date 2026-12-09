/**
 * Test: POST /admin/notification
 * Tests the admin send notification (FCM) endpoint
 * Requires admin authentication
 */
const { TEST_DATA } = require('../../../dist/test/test-accounts.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');

describe('Admin send notification (FCM)', () => {
  // Test 1: Admin can call send-notification with no subscribers
  test('admin-succeeds-empty-collection', async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/notification', {
      notification: {
        title: '@omega.js/backend Test Notification',
        body: 'Testing from @omega.js/backend test suite',
        clickAction: 'https://example.com/test',
      },
    });

    assertSuccess(response, 'Send notification should succeed for admin');
    assert.notStrictEqual(response.data.sent, undefined, 'Response should have sent count');
    assert.notStrictEqual(response.data.deleted, undefined, 'Response should have deleted count');
  });

  // Test 2: Notification with owner filter
  test('with-owner-filter', async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/notification', {
      notification: {
        title: 'Filtered Notification',
        body: 'Testing owner filter',
      },
      filters: {
        owner: TEST_DATA.filterUid,
        limit: 10,
      },
    });

    assertSuccess(response, 'Send notification with filters should succeed');
    assert.notStrictEqual(response.data.sent, undefined, 'Response should have sent count');
  });

  // Test 3: Notification with tags filter
  test('with-tags-filter', async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/notification', {
      notification: {
        title: 'Tagged Notification',
        body: 'Testing tags filter',
      },
      filters: {
        tags: ['test-tag', 'another-tag'],
      },
    });

    assertSuccess(response, 'Send notification with tags filter should succeed');
  });

  // Test 4: Notification with limit filter
  test('with-limit-filter', async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/notification', {
      notification: {
        title: 'Limited Notification',
        body: 'Testing limit filter',
      },
      filters: {
        limit: 5,
      },
    });

    assertSuccess(response, 'Send notification with limit should succeed');
    assert.notStrictEqual(response.data.sent, undefined, 'Response should have sent count');
  });

  // Test 5: Default notification values applied when notification is omitted
  test('default-values-applied', async () => {
    const http = (await emulator()).http.as('admin');
    // Omit notification entirely to test schema defaults are applied
    const response = await http.post('omega/admin/notification', {
      filters: {
        limit: 1,
      },
    });

    assertSuccess(response, 'Send notification with defaults should succeed');
  });

  // Test 6: Send to real FCM token (requires TEST_FCM_TOKEN env var)
  test('send-to-real-token', { skip: !process.env.TEST_FCM_TOKEN ? 'TEST_FCM_TOKEN env var not set' : false }, async () => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/notification', {
      notification: {
        title: '@omega.js/backend Test Notification',
        body: `Test sent at ${new Date().toISOString()}`,
        clickAction: `https://${config.domain}/?test-notification=true`,
      },
      filters: {
        token: process.env.TEST_FCM_TOKEN,
      },
    });

    assertSuccess(response, 'Send notification to real token should succeed');
    assert.notStrictEqual(response.data.sent, undefined, 'Response should have sent count');
  });

  // Test 7: Send to fake token (API succeeds, FCM fails silently)
  test('fake-token-api-succeeds', async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/notification', {
      notification: {
        title: 'Fake Token Test',
        body: 'Testing with invalid token',
      },
      filters: {
        token: 'fake-invalid-token-for-testing',
      },
    });

    assertSuccess(response, 'Send notification to fake token should succeed API-wise');
  });

  // Test 8: Unauthenticated request fails
  test('unauthenticated-rejected', async () => {
    const { http } = await emulator();
    const response = await http.post('omega/admin/notification', {
      notification: {
        title: 'Test Notification',
        body: 'This is a test',
      },
    });

    assertError(response, 401, 'Send notification should fail without authentication');
  });

  // Test 9: Non-admin user fails
  test('non-admin-rejected', async () => {
    const http = (await emulator()).http.as('basic');
    const response = await http.post('omega/admin/notification', {
      notification: {
        title: 'Test Notification',
        body: 'This is a test',
      },
    });

    assertError(response, 403, 'Send notification should fail for non-admin user');
  });
});
