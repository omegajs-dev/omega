// Main-layer tests for lib/push.js: a desktop app reaches the brand's phone apps through Apple
// with the push key this computer keeps for its company, since an app anyone can unpack holds
// none. What it is packed with is its company's id and the apps it sends to.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');
const { computerPushKeys } = require('../../../dist/vendor/devkit/push-keys.js');
const { apnsServer, mintPushKey } = require('../../../dist/vendor/devkit/test/apns-server.js');

const KEY_ID = 'ABC123DEFG';
const messageTo = (device) => ({ device, payload: { aps: { alert: device } } });

/** Give the app what a build packs for its main process: its company, and the phone app it sends to. */
function packedFor(omega, companyId) {
  omega.config.company = { ...omega.config.company, id: companyId };
  omega.config.certificates = { providers: { apple: { apps: [{ bundleId: 'com.fixture.phone', push: ['sandbox'], pushFrom: ['desktop'] }] } } };
}

/** Apple on this machine for the length of `send(options, requests)`. */
async function withApple(send) {
  const server = await apnsServer();
  try {
    return await send({ origins: { sandbox: server.origin } }, server.requests);
  } finally {
    await server.close();
  }
}

describe('push (main)', () => {
  // An app of its own for each, so no key an app has read once answers the other case
  inApp('main', ({ test, omega }) => {
    test('with the company\'s file on this computer the app sends to its phone app, and a testing run holds back a call that names no server', async () => {
      packedFor(omega, 'fixture-co');
      computerPushKeys('fixture-co').write({ sandbox: { key: mintPushKey().key, keyId: KEY_ID, teamId: 'TEAMTEST12' } });

      return withApple(async (options, requests) => {
        const sent = await omega.push.send(messageTo('phone'), options);
        const [{ captured }] = await omega.push.send(messageTo('nobody'));

        return { sent: sent.map(({ ok }) => ok), captured, requests: requests.map(({ device, topic, keyId }) => ({ device, topic, keyId })) };
      });
    }, (value) => assert.deepStrictEqual(value, { sent: [true], captured: true, requests: [{ device: 'phone', topic: 'com.fixture.phone', keyId: KEY_ID }] }));
  });

  inApp('main', ({ test, omega }) => {
    test('with no file each message is answered with the file it looked for, nothing is sent and nothing throws', async () => {
      packedFor(omega, 'keyless-co');

      return withApple(async (options, requests) => ({
        answers: await omega.push.send([messageTo('first'), messageTo('second')], options),
        asked: requests.length,
        file: computerPushKeys('keyless-co').file,
      }));
    }, ({ answers, asked, file }) => {
      assert.strictEqual(asked, 0);
      assert.deepStrictEqual(answers.map(({ ok, refused }) => ({ ok, refused })), Array(2).fill({ ok: false, refused: null }));
      for (const { reason } of answers) assert.ok(reason.includes('no sandbox push key on this computer') && reason.includes(file), reason);
    });
  });
});
