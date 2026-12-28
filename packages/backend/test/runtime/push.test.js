/**
 * Test: `omega.push`, how a backend reaches the brand's phone apps through Apple. It sends with the
 * key in its own env to the apps of the brand's list, fills in the app and the environment the list
 * leaves no choice of, and holds everything back on a testing run unless the call names a server.
 */
const assert = require('node:assert/strict');
const { packPushKey } = require('../../dist/vendor/devkit/push-keys.js');
const { apnsServer, mintPushKey, readPushToken } = require('../../dist/vendor/devkit/test/apns-server.js');
const { recordAttempts } = require('../lib/_connect-attempts.js');
const { ownOmega, ownContext } = require('../lib/_own-omega.js');
const { describe, test } = require('@omega.js/backend/test');

const KEY_ID = 'ABC123DEFG';
const TEAM_ID = 'TEAMTEST12';
const PHONE = { bundleId: 'com.fixture.phone', push: ['sandbox'] };
const WATCH = { bundleId: 'com.fixture.watch', push: ['sandbox'] };

const messageTo = (device) => ({ device, payload: { aps: { alert: device } } });

/** An instance of a brand with these apps and a push key for each environment in its env, on a testing run. */
function sendingTo(...apps) {
  const { key, publicKey } = mintPushKey();
  const packed = packPushKey({ key, keyId: KEY_ID, teamId: TEAM_ID });
  const omega = ownOmega({
    config: { certificates: { providers: { apple: { apps } } } },
    env: { APPLE_PUSH_KEY_SANDBOX: packed, APPLE_PUSH_KEY_PRODUCTION: packed, TEST_EXTENDED_MODE: undefined },
  });

  return { omega, publicKey };
}

/** Apple for one environment, on this machine, and the option of a call that sends to it. */
async function appleFor(t) {
  const server = await apnsServer();
  t.after(() => server.close());

  return { server, options: { origins: { sandbox: server.origin, production: server.origin } } };
}

describe('omega.push on a backend', () => {
  test('a-testing-run-answers-captured-for-each-message-and-reaches-nobody', async (t) => {
    const { omega } = sendingTo(PHONE);
    const attempts = recordAttempts(t);

    for (const push of [omega.push, ownContext(omega).ctx.push]) {
      const answers = await push.send([messageTo('first'), messageTo('second')]);

      assert.deepStrictEqual(answers.map(({ captured }) => captured), [true, true]);
    }
    assert.deepStrictEqual(attempts, []);
  });

  test('a-call-that-names-a-server-sends-there-with-the-key-of-its-env-to-the-one-app-of-the-list', async (t) => {
    const { omega, publicKey } = sendingTo(PHONE);
    const { server, options } = await appleFor(t);

    // One message or a list, on the instance and on a request's ctx alike
    assert.deepStrictEqual((await omega.push.send(messageTo('first'), options)).map(({ ok }) => ok), [true]);
    assert.deepStrictEqual((await ownContext(omega).ctx.push.send([messageTo('second'), messageTo('third')], options)).map(({ ok }) => ok), [true, true]);

    assert.deepStrictEqual(server.requests.map(({ device, topic, payload }) => ({ device, topic, payload })), ['first', 'second', 'third'].map((device) => (
      { device, topic: 'com.fixture.phone', payload: { aps: { alert: device } } }
    )));
    const { keyId, teamId, valid } = readPushToken(server.requests[0].token, publicKey);
    assert.deepStrictEqual({ keyId, teamId, valid }, { keyId: KEY_ID, teamId: TEAM_ID, valid: true });
  });

  test('a-message-that-leaves-a-choice-open-throws-with-the-choices-and-one-that-makes-it-is-sent', async (t) => {
    const { server, options } = await appleFor(t);

    for (const [apps, choices, choice] of [
      [[PHONE, WATCH], ['com.fixture.phone', 'com.fixture.watch'], { app: 'com.fixture.watch' }],
      [[{ ...PHONE, push: ['sandbox', 'production'] }], ['sandbox', 'production'], { environment: 'production' }],
    ]) {
      const { omega } = sendingTo(...apps);

      await assert.rejects(async () => omega.push.send(messageTo('phone'), options), (error) => {
        for (const name of choices) assert.ok(error.message.includes(name), error.message);
        return true;
      });
      assert.strictEqual(server.requests.length, 0);

      const [{ ok }] = await omega.push.send({ ...messageTo('phone'), ...choice }, options);
      assert.strictEqual(ok, true);
      assert.strictEqual(server.requests.splice(0)[0].topic, choice.app || 'com.fixture.phone');
    }
  });
});
