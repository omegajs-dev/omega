/**
 * Test: POST /user/feedback
 * Tests the user submit feedback endpoint
 * Requires authentication, saves feedback to Firestore
 * Note: Makes external call to ITW getApp endpoint
 *
 * Who is asked for a review runs the real route on an instance of the case's own, whose
 * brand the case writes, over a project of its own on the emulator.
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const submitFeedback = loadHandler(require.resolve('../../../dist/omega/routes/user/feedback/post.js'));
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { ownOmega } = require('../../lib/_own-omega.js');
const { buildUser, callHandler } = require('../../lib/_route-harness.js');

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

describe('Who is asked for a review after good feedback', () => {
  const ACME = { id: 'acme', name: 'Acme', url: 'https://acme.test' };
  const { url: _url, ...ACME_WITHOUT_URL } = ACME;
  const SITES = { reviews: { sites: ['reviews.test'] } };
  const NOBODY = { promptReview: false, reviewURL: null };
  const FEEDBACK = { rating: 'love', positive: 'It does all I need, every day, and it has never let me down.', negative: '', comments: '' };

  for (const [what, config, decision] of [
    ['a-brand-that-writes-no-reviews-asks-nobody', { brand: ACME }, NOBODY],
    ['a-brand-with-a-review-site-asks-for-one-there', { brand: ACME, ...SITES }, { promptReview: true, reviewURL: 'https://www.reviews.test/review/acme.test' }],
    ['a-brand-whose-url-names-no-https-asks-for-one-there-too', { brand: { ...ACME, url: 'acme.test' }, ...SITES }, { promptReview: true, reviewURL: 'https://www.reviews.test/review/acme.test' }],
    ['a-brand-with-a-review-site-and-no-url-asks-nobody-and-still-saves-the-feedback', { brand: ACME_WITHOUT_URL, ...SITES }, NOBODY],
  ]) {
    test(what, async () => {
      const own = await ownFirestore();
      const sent = await callHandler({
        omega: ownOmega({ admin: own.admin, config }),
        handler: submitFeedback,
        functionName: 'user-feedback',
        user: buildUser({ auth: { uid: '_test-feedback-reviews', email: 'reviews@acme.test' } }),
        data: FEEDBACK,
      });
      const saved = [...await own.all()].filter(([docPath]) => docPath.startsWith('feedback/')).map(([, doc]) => ({ feedback: doc.feedback, decision: doc.decision }));

      assert.strictEqual(sent.code, 200, JSON.stringify(sent.body));
      assert.deepStrictEqual(sent.body, { review: decision, originalRequest: FEEDBACK });
      assert.deepStrictEqual(saved, [{ feedback: FEEDBACK, decision }]);
    });
  }
});
