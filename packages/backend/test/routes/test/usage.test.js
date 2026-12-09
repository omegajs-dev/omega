/**
 * Test: POST /test/usage
 * Tests the usage tracking API through `consume`: one call
 * checks, counts and writes, and the response reports what is LEFT of both
 * counters rather than the raw fields.
 * This is a suite because we need to track state and verify the counting
 */
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, steps } = require('@omega.js/backend/test');

describe('Usage tracking API', () => {
  const state = {};
  const step = steps();

  // Test 1: Store initial usage state
  test('store-initial-usage', step(async () => {
    const { accounts, firestore } = await emulator();
    // Get the basic account's current usage to track changes
    const userDoc = await firestore.get(`users/${accounts.basic.uid}`);

    state.initialUsage = userDoc?.usage || {};

    // Store initial values for the requests feature (may not exist yet)
    state.initialMonthly = state.initialUsage?.requests?.monthly || 0;
    state.initialDaily = state.initialUsage?.requests?.daily || 0;

    assert.ok(userDoc, 'The basic persona is seeded');
  }));

  // Test 2: Consume usage with default values
  test('consume-default', step(async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/test/usage', {});

    assertSuccess(response, 'Usage consume should succeed');
    assert.notStrictEqual(response.data.feature, undefined, 'Response should contain the feature name');
    assert.notStrictEqual(response.data.amount, undefined, 'Response should contain amount');
    assert.notStrictEqual(response.data.before, undefined, 'Response should contain before values');
    assert.notStrictEqual(response.data.after, undefined, 'Response should contain after values');

    // Verify defaults
    assert.strictEqual(response.data.feature, 'requests', 'Feature should be requests');
    assert.strictEqual(response.data.amount, 1, 'Default amount should be 1');

    // Verify the month counter moved
    assert.strictEqual(response.data.after.used, response.data.before.used + 1, 'The month counter should move by 1');

    // Verify the day counter moved
    assert.strictEqual(response.data.after.day.used, response.data.before.day.used + 1, 'The day counter should move by 1');

    // Store for next test
    state.afterFirstConsume = response.data.after;
  }));

  // Test 3: Verify usage persisted to Firestore
  test('verify-usage-persisted', step(async () => {
    const { accounts, firestore } = await emulator();
    const userDoc = await firestore.get(`users/${accounts.basic.uid}`);

    assert.ok(userDoc?.usage, 'User should have usage object');
    assert.ok(userDoc?.usage?.requests, 'User should have requests usage');

    assert.strictEqual(userDoc.usage.requests.monthly, state.afterFirstConsume.used, 'Persisted monthly should match API response');
    assert.strictEqual(userDoc.usage.requests.daily, state.afterFirstConsume.day.used, 'Persisted daily should match API response');
    assert.ok(userDoc.usage.requests.total > 0, 'Total should be counted too');

    // Verify last timestamp exists
    assert.ok(userDoc.usage.requests.last, 'Should have last object');
    assert.ok(userDoc.usage.requests.last.timestamp, 'Should have last.timestamp');
    assert.ok(userDoc.usage.requests.last.timestampUNIX, 'Should have last.timestampUNIX');
  }));

  // Test 4: Consume a custom amount
  test('consume-custom-amount', step(async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/test/usage', {
      amount: 5,
    });

    assertSuccess(response, 'Custom amount consume should succeed');
    assert.strictEqual(response.data.amount, 5, 'Amount should be 5');

    // Verify both counters moved by 5
    assert.strictEqual(response.data.after.used, response.data.before.used + 5, 'The month counter should move by 5');
    assert.strictEqual(response.data.after.day.used, response.data.before.day.used + 5, 'The day counter should move by 5');

    state.afterCustomAmount = response.data.after;
  }));

  // Test 5: Verify custom amount persisted
  test('verify-custom-amount-persisted', step(async () => {
    const { accounts, firestore } = await emulator();
    const userDoc = await firestore.get(`users/${accounts.basic.uid}`);

    assert.ok(userDoc?.usage?.requests, 'User should have requests usage');

    assert.strictEqual(userDoc.usage.requests.monthly, state.afterCustomAmount.used, 'Requests monthly should be persisted');
    assert.strictEqual(userDoc.usage.requests.daily, state.afterCustomAmount.day.used, 'Requests daily should be persisted');
  }));

  // Test 6: Multiple consumes accumulate
  test('multiple-consumes-accumulate', step(async () => {
    const { http } = await emulator();
    // First consume
    const response1 = await http.as('basic').post('omega/test/usage', {});

    assertSuccess(response1, 'First consume should succeed');

    // Second consume
    const response2 = await http.as('basic').post('omega/test/usage', {});

    assertSuccess(response2, 'Second consume should succeed');

    // Third consume with a custom amount
    const response3 = await http.as('basic').post('omega/test/usage', {
      amount: 3,
    });

    assertSuccess(response3, 'Third consume should succeed');

    // Verify accumulation: should be initial + 1 (test 2) + 5 (test 4) + 1 + 1 + 3 = initial + 11
    const expectedMonthly = state.initialMonthly + 11;
    const expectedDaily = state.initialDaily + 11;

    assert.strictEqual(response3.data.after.used, expectedMonthly, `The month counter should accumulate to ${expectedMonthly}`);
    assert.strictEqual(response3.data.after.day.used, expectedDaily, `The day counter should accumulate to ${expectedDaily}`);
  }));

  // Test 7: Unauthenticated usage tracks by IP in usage collection
  test('unauthenticated-usage-by-ip', step(async () => {
    const { http } = await emulator();
    // Unauthenticated requests use IP as key (no proxy headers in emulator, so falls back to 'unknown')
    state.unauthKey = 'unknown';

    const response = await http.as('none').post('omega/test/usage', {});

    assertSuccess(response, 'Unauthenticated usage consume should succeed');
    assert.strictEqual(response.data.authenticated, false, 'Should report as unauthenticated');
    assert.strictEqual(response.data.key, state.unauthKey, 'Key should be unknown');

    // Verify both counters moved
    assert.strictEqual(response.data.after.used, response.data.before.used + 1, 'The month counter should move by 1');
    assert.strictEqual(response.data.after.day.used, response.data.before.day.used + 1, 'The day counter should move by 1');

    state.unauthMonthly = response.data.after.used;
  }));

  // Test 8: Verify unauthenticated usage persisted to usage collection
  test('verify-unauthenticated-usage-persisted', step(async () => {
    const { firestore } = await emulator();
    const usageDoc = await firestore.get(`usage/${state.unauthKey}`);

    assert.ok(usageDoc, 'Usage doc should exist in usage collection');
    assert.ok(usageDoc?.requests, 'Usage doc should have the requests feature');
    assert.strictEqual(usageDoc.requests.monthly, state.unauthMonthly, 'Persisted monthly should match');
  }));

  // Test 9: Cron resets daily counters for authenticated users
  // omega_cronDaily runs all daily jobs serially; reset-usage is at the end of
  // the alphabetical sequence. In EXTENDED mode the real-API jobs ahead of
  // it can take ~50s combined.
  test('cron-resets-daily-counters', step(async (t) => {
    const { accounts, firestore, pubsub } = await emulator();
    // Verify daily counter is > 0 before cron
    const beforeDoc = await firestore.get(`users/${accounts.basic.uid}`);
    assert.ok(beforeDoc?.usage?.requests?.daily > 0, 'Daily counter should be > 0 before cron');

    // Store monthly and total before cron (should NOT be reset by daily cron)
    state.monthlyBeforeCron = beforeDoc.usage.requests.monthly;
    state.totalBeforeCron = beforeDoc.usage.requests.total;

    // Trigger cron via PubSub
    await pubsub.trigger('omega_cronDaily');

    // Wait for cron to reset the daily counter: omega_cronDaily runs every daily
    // job in turn, and in EXTENDED mode the real-API jobs can take 40-50s before
    // reset-usage (alphabetical tail) runs. 70s is that headroom.
    await t.waitFor(async () => {
      const doc = await firestore.get(`users/${accounts.basic.uid}`);
      assert.strictEqual(doc?.usage?.requests?.daily, 0, 'Daily counter should be reset to 0 by cron');
    }, { timeout: 70000, interval: 500 });
  }));

  // Test 10: Cron preserves monthly and total counters (non-1st of month)
  test('cron-preserves-monthly-and-total', step(async () => {
    const { accounts, firestore } = await emulator();
    const afterDoc = await firestore.get(`users/${accounts.basic.uid}`);

    // The daily cron resets monthly counters on the 1st BY DESIGN
    // (reset-usage.js), and the functions process may sit in a different
    // timezone than this test process, so on a month boundary in either
    // calendar a reset-to-zero is the correct outcome too
    const boundary = new Date().getDate() === 1 || new Date().getUTCDate() === 1;
    const monthlyOk = afterDoc.usage.requests.monthly === state.monthlyBeforeCron
      || (boundary && afterDoc.usage.requests.monthly === 0);
    assert.strictEqual(monthlyOk, true, 'Monthly counter should be preserved after daily cron (or reset when the run crosses the 1st)');
    assert.strictEqual(afterDoc.usage.requests.total, state.totalBeforeCron, 'Total counter should be preserved after daily cron');
  }));

  // Test 11: Cron deletes unauthenticated usage collection
  test('cron-deletes-unauthenticated-usage', step(async (t) => {
    const { firestore } = await emulator();
    // The cron was already triggered in test 9, so the usage collection should be deleted
    await t.waitFor(async () => {
      const doc = await firestore.get(`usage/${state.unauthKey}`);
      assert.ok(!doc, 'Usage collection doc should be deleted by cron');
    }, { timeout: 10000, interval: 500 });
  }));

  // Test 12: Daily counter accumulates after cron reset
  test('daily-counter-accumulates-after-reset', step(async () => {
    const { http } = await emulator();
    // After cron reset the day counter to 0, new consumes start from 0
    const response = await http.as('basic').post('omega/test/usage', {
      amount: 3,
    });

    assertSuccess(response, 'Consume after cron reset should succeed');
    assert.strictEqual(response.data.before.day.used, 0, 'The day counter should be 0 after cron reset');
    assert.strictEqual(response.data.after.day.used, 3, 'The day counter should be 3 after consuming');

    // Monthly should have continued accumulating (not reset)
    assert.strictEqual(response.data.after.used, response.data.before.used + 3, 'The month counter should continue accumulating');
  }));

  // Test 13: A negative amount clamps to 0 instead of DECREMENTING the
  // counter, or an unauthenticated caller could zero their own bucket. Last in
  // the suite: it must not move the counters the tests above assert on.
  test('negative-amount-clamps-to-zero', step(async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/test/usage', {
      amount: -5,
    });

    assertSuccess(response, 'A negative amount should be accepted and clamped, not rejected');
    assert.strictEqual(response.data.amount, 0, 'Amount should clamp to 0');

    assert.strictEqual(response.data.after.used, response.data.before.used, 'The month counter must not go down');
    assert.strictEqual(response.data.after.day.used, response.data.before.day.used, 'The day counter must not go down');
  }));

  // Test 14: The same clamp for an UNAUTHENTICATED caller, whose usage doc is
  // keyed by IP: the exact bucket the unclamped amount let anyone reset.
  test('negative-amount-clamps-for-unauthenticated-callers', step(async () => {
    const { http } = await emulator();
    const response = await http.as('none').post('omega/test/usage', {
      amount: -5,
    });

    assertSuccess(response, 'Unauthenticated consume should succeed');
    assert.strictEqual(response.data.authenticated, false, 'Should report as unauthenticated');
    assert.strictEqual(response.data.amount, 0, 'Amount should clamp to 0');
    assert.strictEqual(response.data.after.used, response.data.before.used, 'The month counter must not go down');
  }));

  // Test 15: A `uid` in the body counts against THAT account's document
  // through usage.forUser, while the signed-in caller's counter stays put
  test('consume-for-another-account', step(async () => {
    const { http, accounts, firestore } = await emulator();
    const callerPath = `users/${accounts.basic.uid}`;
    const otherPath = `users/${accounts['premium-active'].uid}`;

    const callerBefore = (await firestore.get(callerPath))?.usage?.requests || {};
    const otherBefore = (await firestore.get(otherPath))?.usage?.requests || {};

    const response = await http.as('basic').post('omega/test/usage', {
      uid: accounts['premium-active'].uid,
    });

    assertSuccess(response, 'Consume for another account should succeed');

    const callerAfter = (await firestore.get(callerPath))?.usage?.requests || {};
    const otherAfter = (await firestore.get(otherPath))?.usage?.requests || {};

    assert.strictEqual(otherAfter.monthly, (otherBefore.monthly || 0) + 1, 'The named account\'s month counter should move by 1');
    assert.strictEqual(otherAfter.total, (otherBefore.total || 0) + 1, 'The named account\'s total should move by 1');
    assert.strictEqual(callerAfter.monthly, callerBefore.monthly, 'The caller\'s month counter must not move');
    assert.strictEqual(callerAfter.total, callerBefore.total, 'The caller\'s total must not move');
  }));
});
