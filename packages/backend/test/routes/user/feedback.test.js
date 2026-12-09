/**
 * Test: POST /user/feedback
 * Tests the user submit feedback endpoint
 * Requires authentication, saves feedback to Firestore
 * Note: Makes external call to ITW getApp endpoint
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');
describe('User submit feedback', () => {
  // Test 1: Authenticated user can submit feedback
  test('authenticated-user-succeeds', async () => {
    const http = (await emulator()).http.as('basic');
    const response = await http.post('omega/user/feedback', {
      rating: 'like',
      like: 'Great app! Works well.',
      dislike: '',
    });

    assertSuccess(response, 'Submit feedback should succeed for authenticated user');
    assert.notStrictEqual(response.data.review, undefined, 'Response should contain review decision');
    assert.notStrictEqual(response.data.originalRequest, undefined, 'Response should contain original request');
  });

  // Test 2: Feedback with love rating
  test('love-rating-succeeds', async () => {
    const http = (await emulator()).http.as('basic');
    const response = await http.post('omega/user/feedback', {
      rating: 'love',
      like: 'Absolutely love this app! Best thing ever! Highly recommend!',
      dislike: '',
    });

    assertSuccess(response, 'Submit feedback with love rating should succeed');
    assert.notStrictEqual(response.data.review.promptReview, undefined, 'Response should have promptReview flag');
    assert.strictEqual(typeof response.data.review.promptReview, 'boolean', 'promptReview should be a boolean');
  });

  // Test 3: Feedback with dislike
  test('dislike-feedback-succeeds', async () => {
    const http = (await emulator()).http.as('basic');
    const response = await http.post('omega/user/feedback', {
      rating: 'dislike',
      like: '',
      dislike: 'Could use some improvements in the UI',
    });

    assertSuccess(response, 'Submit negative feedback should succeed');
    assert.notStrictEqual(response.data.review, undefined, 'Response should contain review decision');
  });

  // Test 4: Premium user can submit feedback
  test('premium-user-succeeds', async () => {
    const http = (await emulator()).http.as('premium-active');
    const response = await http.post('omega/user/feedback', {
      rating: 'like',
      like: 'Premium features are great!',
      dislike: '',
    });

    assertSuccess(response, 'Submit feedback should succeed for premium user');
  });

  // Test 5: Unauthenticated request fails
  test('unauthenticated-rejected', async () => {
    const { http } = await emulator();
    const response = await http.post('omega/user/feedback', {
      rating: 'like',
      like: 'Test',
      dislike: '',
    });

    assertError(response, 401, 'Submit feedback should fail without authentication');
  });
});
