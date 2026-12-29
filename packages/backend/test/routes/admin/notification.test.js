/**
 * Test: POST /admin/notifications
 * Tests the admin send notification (FCM) endpoint
 * Requires admin authentication
 */
const { TEST_DATA } = require('../../../dist/test/test-accounts.js');
const notification = require('../../../dist/omega/libraries/notification.js');
const { ownPush, subscribers, answerOf } = require('../../lib/_own-push.js');
const { failLookups } = require('../../lib/_firestore-faults.js');
const { assertNoneHolds } = require('../../lib/_request-lines.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');

const CAPTURE_SKIP = process.env.TEST_EXTENDED_MODE ? 'TEST_EXTENDED_MODE sends for real' : false;
const PUSH = { title: 'A push', body: 'Testing the answer of a send', clickAction: 'https://example.com/test' };

describe('Admin send notification (FCM)', () => {
  // Test 1: Admin can call send-notification with no subscribers
  test('admin-succeeds-empty-collection', async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/notifications', {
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

  // Test 2: An owner with no token
  test('with-owner-filter', async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/notifications', {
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
    assert.strictEqual(response.data.captured, 0, 'No token matches, so none is captured');
    assert.strictEqual(response.data.sent, 0, 'and none is sent');
  });

  // Test 3: Notification with tags filter
  test('with-tags-filter', async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/notifications', {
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
    const response = await http.post('omega/admin/notifications', {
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
    const response = await http.post('omega/admin/notifications', {
      filters: {
        limit: 1,
      },
    });

    assertSuccess(response, 'Send notification with defaults should succeed');
  });

  // Test 6: Send to real FCM token (a plain run captures it, so only --extended reaches the device)
  test('send-to-real-token', { skip: !process.env.TEST_EXTENDED_MODE || !process.env.TEST_FCM_TOKEN
    ? 'needs TEST_EXTENDED_MODE and a TEST_FCM_TOKEN env var'
    : false }, async () => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/notifications', {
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
    assert.strictEqual(response.data.sent, 1, 'The device got it');
    assert.strictEqual(response.data.captured, 0, 'and nothing was captured');
  });

  // Test 7: The emulator captures a single token in place of sending to it
  test('one-token-is-captured', { skip: CAPTURE_SKIP }, async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/notifications', {
      notification: {
        title: 'Captured Notification',
        body: 'Testing the capture',
      },
      filters: {
        token: 'notification-capture-one-token',
      },
    });

    assertSuccess(response, 'Send notification to one token should succeed');
    assert.strictEqual(response.data.captured, 1, 'The token is counted as captured');
    assert.strictEqual(response.data.sent, 0, 'and nothing was sent');
  });

  // A null object is a value the schema keeps: a null notification names nothing to send, null filters filter nothing
  test('a-null-notification-is-refused-and-null-filters-are-no-filters', { skip: CAPTURE_SKIP }, async () => {
    const http = (await emulator()).http.as('admin');
    const refused = await http.post('omega/admin/notifications', { notification: null });
    const unfiltered = await http.post('omega/admin/notifications', {
      notification: { title: 'Unfiltered Notification', body: 'Testing null filters', clickAction: 'https://example.com/test' },
      filters: null,
    });

    assertError(refused, 400, 'A null notification is refused');
    assertSuccess(unfiltered, 'Null filters send as no filters');
  });

  // Test 8: The owner filter decides what is captured, and no record is deleted as a bad token
  test('stored-tokens-are-captured-by-owner', { skip: CAPTURE_SKIP }, async () => {
    const { firestore, http } = await emulator();
    const owner = 'notification-capture-owner';
    const tokens = {
      'notification-capture-a': owner,
      'notification-capture-b': owner,
      'notification-capture-other': `${owner}-other`,
    };

    for (const [token, tokenOwner] of Object.entries(tokens)) {
      await firestore.set(`notifications/${token}`, { token, owner: tokenOwner, tags: [] });
    }

    const response = await http.as('admin').post('omega/admin/notifications', {
      notification: {
        title: 'Captured Notification',
        body: 'Testing the capture by owner',
      },
      filters: { owner },
    });

    assertSuccess(response, 'Send notification to an owner should succeed');
    assert.strictEqual(response.data.captured, 2, 'Only that owner\'s tokens are captured');
    assert.strictEqual(response.data.sent, 0, 'and nothing was sent');

    for (const token of Object.keys(tokens)) {
      assert.ok(await firestore.exists(`notifications/${token}`), `${token} keeps its record`);
    }
  });

  // Test 9: The capture stands before Google's client, never after it. A spy, not a stub:
  // a call still goes through, and the connect trap refuses it.
  test('a-capture-never-calls-google', { skip: CAPTURE_SKIP }, async (t) => {
    const { omega, ctx } = await emulator();
    const sendEach = t.mock.method(omega.firebase.admin.messaging(), 'sendEach');

    await notification.send(ctx, {
      title: 'Captured Notification',
      body: 'Testing that Google is never called',
      clickAction: 'https://example.com/test',
      filters: { token: 'notification-capture-one-token' },
    });

    assert.strictEqual(sendEach.mock.callCount(), 0, 'Google is never called');
  });

  // Test 10: A token Google refuses is deleted. The ctx is real but for isTesting(), so the send is
  // reached; the stand-in replaces it because Google alone can refuse a token, and nothing may reach it.
  test('a-token-google-refuses-loses-its-record', async (t) => {
    const { omega, ctx, firestore } = await emulator();
    const deliveringCtx = Object.create(ctx, { isTesting: { value: () => false } });
    const owner = 'notification-refused-owner';
    const [good, refused] = ['notification-refused-good', 'notification-refused-bad'];

    for (const token of [good, refused]) {
      await firestore.set(`notifications/${token}`, { token, owner, tags: [] });
    }

    t.mock.method(omega.firebase.admin.messaging(), 'sendEach', async (messages) => ({
      successCount: 1,
      failureCount: 1,
      responses: messages.map(({ token }) => (token === refused
        ? { success: false, error: { code: 'messaging/registration-token-not-registered' } }
        : { success: true, messageId: 'sent' })),
    }));

    const result = await notification.send(deliveringCtx, {
      title: 'Refused Notification',
      body: 'Testing that a refused token is deleted',
      clickAction: 'https://example.com/test',
      filters: { owner },
    });

    assert.strictEqual(await firestore.exists(`notifications/${refused}`), false, 'The refused token is gone');
    assert.strictEqual(await firestore.exists(`notifications/${good}`), true, 'and the other keeps its record');
    assert.deepStrictEqual(result, { subscribers: 2, batches: 1, sent: 1, captured: 0, deleted: 1 }, 'The answer counts one of each, and a dead token is no error');
  });

  // --- A failed send is answered, never thrown ---

  test('a-lone-token-google-fails-answers-its-error', async () => {
    const { ctx } = await ownPush({ google: () => { throw new Error('Google is down'); } });
    const result = await notification.send(ctx, { ...PUSH, filters: { token: 'lone-token' } });

    assert.deepStrictEqual(result, { subscribers: 1, batches: 0, sent: 0, captured: 0, deleted: 0, error: 'Google is down' });
  });

  test('a-token-read-that-fails-answers-its-error', async () => {
    const { ctx, admin, batches } = await ownPush({ docs: subscribers(['unread-token'], 'unread-owner') });
    failLookups(admin, ['unread-owner']);
    const result = await notification.send(ctx, { ...PUSH, filters: { owner: 'unread-owner' } });

    assert.deepStrictEqual(result, { subscribers: 0, batches: 0, sent: 0, captured: 0, deleted: 0, error: 'firestore unavailable' });
    assert.strictEqual(batches.length, 0, 'nothing was sent');
  });

  // Google takes 500 messages a batch, so 501 tokens are two
  test('a-batch-google-fails-lets-the-next-one-out-and-answers-its-error', async () => {
    const tokens = Array.from({ length: 501 }, (_, index) => `batched-token-${index}`);
    const { ctx, batches } = await ownPush({
      docs: subscribers(tokens),
      google: (batch) => {
        if (batch.length === 500) throw new Error('Google is down');

        return answerOf(batch);
      },
    });
    const result = await notification.send(ctx, PUSH);

    assert.deepStrictEqual(batches.map((batch) => batch.length), [500, 1], 'both batches reached Google');
    assert.deepStrictEqual(result, { subscribers: 501, batches: 1, sent: 1, captured: 0, deleted: 0, error: 'Google is down' });
  });

  // Google's client answers a refusal of every message this way, and never throws it
  test('a-batch-google-refuses-whole-answers-its-error', async () => {
    const { ctx } = await ownPush({
      docs: subscribers(['refused-a', 'refused-b']),
      google: (batch) => answerOf(batch, () => ({ code: 'messaging/third-party-auth-error', message: 'Auth error from Web Push' })),
    });
    const result = await notification.send(ctx, PUSH);

    assert.deepStrictEqual(result, { subscribers: 2, batches: 1, sent: 0, captured: 0, deleted: 0, error: 'Auth error from Web Push' });
  });

  test('a-batch-of-dead-tokens-alone-is-cleaned-and-answers-no-error', async () => {
    const { ctx } = await ownPush({
      docs: subscribers(['dead-a', 'dead-b']),
      google: (batch) => answerOf(batch, () => ({ code: 'messaging/registration-token-not-registered', message: 'Not registered' })),
    });
    const result = await notification.send(ctx, PUSH);

    assert.deepStrictEqual(result, { subscribers: 2, batches: 1, sent: 0, captured: 0, deleted: 2 });
  });

  // Whoever holds a push token whole can push to its device
  test('the-lines-of-a-push-hold-the-end-of-its-token-alone', async () => {
    const token = 'push-token-of-one-device-0123456789';
    const { ctx, logs } = await ownPush({
      docs: subscribers([token]),
      google: (batch) => answerOf(batch, () => ({ code: 'messaging/registration-token-not-registered', message: 'Not registered' })),
    });
    await notification.send(ctx, { ...PUSH, filters: { token } });

    for (const start of ['Sending to specific token', 'Deleted bad token']) {
      assert.ok(logs.some((line) => line.startsWith(start) && line.includes('…23456789')), `a line of "${start}" names the device: ${logs.join('\n')}`);
    }
    assertNoneHolds(logs, [token]);
  });

  // Test 11: Unauthenticated request fails
  test('unauthenticated-rejected', async () => {
    const { http } = await emulator();
    const response = await http.post('omega/admin/notifications', {
      notification: {
        title: 'Test Notification',
        body: 'This is a test',
      },
    });

    assertError(response, 401, 'Send notification should fail without authentication');
  });

  // Test 12: Non-admin user fails
  test('non-admin-rejected', async () => {
    const http = (await emulator()).http.as('basic');
    const response = await http.post('omega/admin/notifications', {
      notification: {
        title: 'Test Notification',
        body: 'This is a test',
      },
    });

    assertError(response, 403, 'Send notification should fail for non-admin user');
  });
});
