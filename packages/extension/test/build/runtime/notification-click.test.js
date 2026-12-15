// A click on a push notification Firebase drew opens the message's link, in the real
// worker of a scratch build. Two ends are stood in for, the desktop of whoever runs the
// suite: the click is an event the case dispatches, and the window it opens is noted.

const assert = require('node:assert/strict');
const { describe, test, before, after } = require('@omega.js/extension/test');
const { chromeMissing } = require('../../../dist/vendor/devkit/test/browser.js');
const { omegaExtension } = require('../../lib/_omega-extension.js');

const LINK = 'https://brand.test/sale';

describe('a click on a push notification opens its link', { skip: chromeMissing(__dirname) }, () => {
  let extension;
  before(async () => { extension = await omegaExtension(); });
  after(() => extension?.close());

  for (const [named, message, opens] of [
    ['the notification\'s click_action', { notification: { title: 'Sale', click_action: LINK } }, LINK],
    ['the data\'s click_action', { notification: { title: 'Sale' }, data: { click_action: LINK } }, LINK],
    ['fcmOptions alone', { notification: { title: 'Sale' }, fcmOptions: { link: LINK } }, LINK],
    ['no link at all, so the extension\'s own root', { notification: { title: 'Sale' } }, '/'],
  ]) {
    test(`a message with ${named}`, async () => {
      const opened = await extension.inWorker((sent) => {
        const urls = [];
        Clients.prototype.openWindow = async (url) => { urls.push(url); };
        const click = new Event('notificationclick');
        self.dispatchEvent(Object.assign(click, { notification: { data: { FCM_MSG: sent }, close: () => {} }, waitUntil: () => {} }));
        return urls;
      }, message);
      assert.deepStrictEqual(opened, [opens]);
    });
  }
});
