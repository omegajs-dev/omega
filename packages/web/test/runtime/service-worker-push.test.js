/**
 * One push, one notification, and a click that opens its link. Firebase's own
 * library draws a message that carries a `notification` block, so the worker
 * draws only one that carries none; both kinds keep the message on the
 * notification, where the click finds the link.
 */
const assert = require('node:assert/strict');
const { describe, test, before } = require('@omega.js/web/test');
const { workerSource, workerPage } = require('../lib/service-worker.js');

const LINK = 'https://brand.test/sale?cb=1';

// What a browser receives of the message the backend sends
// (packages/backend/src/omega/libraries/notification.js): FCM folds `webpush` into it.
const SENT = {
  notification: { title: 'Sale', body: 'Today only', icon: 'https://brand.test/mark.png', click_action: LINK },
  data: { click_action: LINK },
  fcmOptions: { link: LINK },
};

describe('service-worker-push', () => {
  let source;

  before(async () => { source = await workerSource(); });

  test('a push with a notification block draws one notification, with its title, body and icon, and opens its link', async (t) => {
    const { push, click } = await workerPage(t, { source });

    const drawn = await push(SENT);

    assert.deepStrictEqual(drawn.map(({ title, options: { body, icon } }) => ({ title, body, icon })), [
      { title: 'Sale', body: 'Today only', icon: 'https://brand.test/mark.png' },
    ]);
    assert.strictEqual(await click(), LINK);
  });

  test('a push of data alone draws one notification off that data, and opens its link', async (t) => {
    const { push, click } = await workerPage(t, { source });

    const drawn = await push({ data: { title: 'Sale', body: 'Today only', icon: 'https://brand.test/mark.png', click_action: LINK } });

    assert.deepStrictEqual(drawn.map(({ title, options: { body, icon } }) => ({ title, body, icon })), [
      { title: 'Sale', body: 'Today only', icon: 'https://brand.test/mark.png' },
    ]);
    assert.strictEqual(await click(), LINK);
  });

  test('a link that rides only in fcmOptions is opened, for both kinds', async (t) => {
    for (const message of [{ notification: { title: 'Sale' } }, { data: { title: 'Sale' } }]) {
      const { push, click } = await workerPage(t, { source });

      await push({ ...message, fcmOptions: { link: LINK } });

      assert.strictEqual(await click(), LINK);
    }
  });

  test('a message with no link opens the home page, for both kinds', async (t) => {
    for (const message of [{ notification: { title: 'Sale' } }, { data: { title: 'Sale' } }]) {
      const { push, click } = await workerPage(t, { source });

      await push(message);

      assert.strictEqual(await click(), '/');
    }
  });

  test('a brand\'s own click listener hears every click but the one on the body of a notification Firebase drew', async (t) => {
    const { inWorker } = await workerPage(t, { source: await workerSource(`import omega from '@omega.js/web/service-worker';
omega.initialize();
self.heard = [];
self.addEventListener('notificationclick', (event) => { self.heard.push(event.kind); });`) });

    const heard = await inWorker(() => {
      const click = (kind, data, action) => self.dispatchEvent(Object.assign(new Event('notificationclick'), {
        kind, action, notification: { data, close: () => {} }, waitUntil: () => {},
      }));
      const firebase = { FCM_MSG: { notification: { title: 'Sale' } } };
      click('Firebase\'s, on its body', firebase, '');
      click('Firebase\'s, on an action button', firebase, 'later');
      click('a push of data alone', { data: {} }, '');
      click('the brand\'s own', undefined, '');
      return self.heard;
    });

    assert.deepStrictEqual(heard, ['Firebase\'s, on an action button', 'a push of data alone', 'the brand\'s own']);
  });
});
