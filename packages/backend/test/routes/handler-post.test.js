/**
 * Test: POST /handler/post, the push that announces a guest post
 *
 * The round trip runs on the emulator, which captures a push in place of sending
 * it. The delivering and the failing sends run the real route on an instance of the
 * case's own, whose one stand-in is Google's send (_own-push.js).
 */
const { loadHandler } = require('../../dist/omega/libraries/load-handler.js');
const handler = loadHandler(require.resolve('../../dist/omega/routes/handler/post/post.js'));
const { ownPush, subscribers } = require('../lib/_own-push.js');
const { recordingResponse } = require('../lib/_route-harness.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess } = require('@omega.js/backend/test');

const CAPTURE_SKIP = process.env.TEST_EXTENDED_MODE ? 'TEST_EXTENDED_MODE sends for real' : false;
const POST = { url: 'a-guest-post', title: 'A guest post' };
const SUBSCRIBER = subscribers(['handler-post-token']);

/**
 * Run the route on an instance of the case's own, with one subscriber.
 * @param {object} [options]
 * @param {string} [options.websiteUrl] - The instance's website address
 * @param {object} [options.images] - The brand's pictures; without it the brand writes none
 * @param {Function} [options.google] - Google's answer to a batch (_own-push.js)
 * @param {object} [options.post] - More of the post, over POST
 * @returns {Promise<{ sent: object, batches: object[][], logs: string[] }>} The answer, what Google was handed, and the log
 */
async function announce({ websiteUrl = 'https://acme.example', images, google, post } = {}) {
  const res = recordingResponse();
  const { omega, ctx, logs, batches } = await ownPush({
    docs: SUBSCRIBER,
    google,
    exchange: { req: { method: 'POST', headers: {}, query: {}, body: {} }, res },
  });
  omega.project.websiteUrl = websiteUrl;
  if (images) omega.config.brand.images = images;

  await handler({
    ctx,
    omega,
    user: { authenticated: true, roles: { admin: true } },
    data: { ...POST, invoiceNote: '', sendNotification: true, ...post },
    analytics: ctx.analytics,
  });

  return { sent: res.sent, batches, logs };
}

describe('POST /handler/post: the push that announces a guest post', () => {
  test('an-admin-post-pushes-to-the-subscribers', { skip: CAPTURE_SKIP }, async () => {
    const { firestore, http } = await emulator();

    for (const [docPath, doc] of Object.entries(SUBSCRIBER)) {
      await firestore.set(docPath, doc);
    }

    const response = await http.as('admin').post('omega/handler/post', POST);

    assertSuccess(response, 'the guest post is handled');
    assert.strictEqual(response.data.notification.success, true);
    assert.ok(response.data.notification.data.captured >= 1, `the push reached the stored token: ${JSON.stringify(response.data.notification)}`);
  });

  test('sendNotification-false-pushes-nothing', async () => {
    const { http } = await emulator();
    const response = await http.as('admin').post('omega/handler/post', { ...POST, sendNotification: false });

    assertSuccess(response, 'the guest post is handled');
    assert.deepStrictEqual(response.data.notification, { success: false, data: {} });
  });

  test('the-push-opens-the-blog-of-the-website', async () => {
    const { sent, batches } = await announce();

    assert.strictEqual(sent.code, 200);
    assert.deepStrictEqual(sent.body.notification, { success: true, data: { subscribers: 1, batches: 1, sent: 1, captured: 0, deleted: 0 } });
    assert.strictEqual(batches.flat().length, 1, 'the one subscriber is sent to');
    assert.match(batches[0][0].webpush.fcm_options.link, /^https:\/\/acme\.example\/blog\?cb=\d+$/);
  });

  test('the-push-carries-the-brandmark-as-its-icon-and-none-for-a-brand-with-no-pictures', async () => {
    const icons = ({ batches }) => batches.flat().map(({ notification, webpush }) => [notification.imageUrl, webpush.notification.icon]);
    const icon = 'https://acme.example/assets/brandmark.png';

    assert.deepStrictEqual(icons(await announce()), [[undefined, undefined]]);
    assert.deepStrictEqual(icons(await announce({ images: { brandmark: '/assets/brandmark.png' } })), [[icon, icon]]);
  });

  test('a-push-google-fails-is-answered-as-not-sent-with-its-error', async () => {
    const { sent, batches, logs } = await announce({ google: () => { throw new Error('Google is down'); } });

    assert.strictEqual(batches.length, 1, 'the premise: the send reached Google');
    assert.strictEqual(sent.code, 200, 'the post itself is still handled');
    assert.deepStrictEqual(sent.body.notification, {
      success: false,
      data: { subscribers: 1, batches: 0, sent: 0, captured: 0, deleted: 0, error: 'Google is down' },
    });
    assert.ok(logs.some((line) => line.includes('Google is down')), `the failure is logged: ${logs.join('\n')}`);
  });

  test('a-website-address-that-is-no-url-is-answered-as-not-sent', async () => {
    const { sent, batches, logs } = await announce({ websiteUrl: 'not a url' });

    assert.strictEqual(sent.code, 200, 'the post itself is still handled');
    assert.deepStrictEqual(sent.body.notification, { success: false, data: {} });
    assert.strictEqual(batches.length, 0, 'nothing was sent');
    assert.ok(logs.some((line) => line.includes('Failed to send notification')), `the failure is logged: ${logs.join('\n')}`);
  });
});

describe('POST /handler/post: an invoice amount that is no whole number', () => {
  for (const [named, post] of [
    ['with-an-address-to-bill', { invoiceEmail: 'writer@example.com', invoiceUnitAmount: 70.5 }],
    ['with-nobody-to-bill', { invoiceUnitAmount: 70.5 }],
  ]) {
    test(`${named}-is-a-400-before-anything-is-sent`, async () => {
      const { sent, batches } = await announce({ post });

      assert.strictEqual(sent.code, 400);
      assert.match(sent.body, /^invoiceUnitAmount must be a whole number/);
      assert.strictEqual(batches.length, 0, 'no push went out');
    });
  }
});
