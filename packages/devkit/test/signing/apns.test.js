/**
 * apns.js: the one sender to Apple's push service, for a backend, a desktop app and the check of
 * a new key. A real HTTP/2 server on a loopback port stands where Apple does, so each case reads
 * what really went over the wire. Whatever Apple or the network does is an answer, never an error.
 */
const assert = require('node:assert/strict');
const dgram = require('node:dgram');
const net = require('node:net');
const { describe, test, mkTmp, ownEnv, start, describeRun } = require('@omega.js/devkit/test');

const { apnsServer, mintPushKey, readPushToken } = require('../../src/test/apns-server.js');
const { createPushClient } = require('../../src/apns.js');
const { computerPushKeys } = require('../../src/push-keys.js');

const KEY_ID = 'ABC123DEFG';
const TEAM_ID = 'TEAMTEST12';
const MINUTE = 60_000;

/** A server of the case's own, closed with it. */
async function serverFor(t, answer) {
  const server = await apnsServer(answer);
  t.after(() => server.close());
  return server;
}

const held = ({ key }, keyId = KEY_ID) => ({ key, keyId, teamId: TEAM_ID });

/** One message to a device, about whom the payload says. */
const messageTo = (device, options) => ({ device, topic: 'com.acme.phone', environment: 'sandbox', payload: { aps: { alert: device } }, ...options });

/** What an answer means for the sender, its reason left out. */
const meaningOf = ({ ok, refused }) => ({ ok, refused });

// The two questions of a name lookup, by the number DNS has for each
const QUESTIONS = { 1: 'A', 28: 'AAAA' };

/**
 * A name server of the case's own on a loopback port. `answers` says whether it gives this
 * computer's address to a question for an IPv4 one; any other question never gets an answer.
 * @returns {Promise<{ port: number, asked: string[] }>} `asked` is the kind of each question, in order.
 */
async function nameServer(t, { answers }) {
  const asked = [];
  const server = dgram.createSocket('udp4');
  server.on('message', (question, from) => {
    // The name ends on a zero, and its kind and class follow in two bytes each
    const end = question.indexOf(0, 12) + 5;
    const kind = QUESTIONS[question.readUInt16BE(end - 4)];
    asked.push(kind);
    if (!answers || kind !== 'A') return;

    const head = [0x81, 0x80, 0, 1, 0, 1, 0, 0, 0, 0];
    const record = [0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 127, 0, 0, 1];
    server.send(Buffer.concat([question.subarray(0, 2), Buffer.from(head), question.subarray(12, end), Buffer.from(record)]), from.port, from.address);
  });
  await new Promise((resolve) => server.bind(0, '127.0.0.1', resolve));
  t.after(() => server.close());

  return { port: server.address().port, asked };
}

/**
 * One send by a process of its own, which has to end by itself, with a key for each environment.
 * @param {object} client - What createPushClient takes beside the keys.
 * @param {object[]} messages - The messages.
 * @param {object} [options] - `names`, the name server its lookups ask in place of this computer's.
 * @returns {Promise<object[]>} The answers.
 */
async function sendApart(client, messages, { names } = {}) {
  const key = held(mintPushKey());
  // Node's own resolver on another server, and no question that goes past it to the system
  const ownNames = names ? `
    const dns = require('node:dns');
    const { Resolver } = dns.promises;
    dns.promises.Resolver = class extends Resolver { constructor(options) { super(options); this.setServers(['127.0.0.1:${names.port}']); } };
    dns.lookup = (name, options, done) => done(new Error('the system was asked for ' + name));
  ` : '';
  const sender = start(process.execPath, ['-e', `${ownNames}
    const { createPushClient } = require(${JSON.stringify(require.resolve('../../src/apns.js'))});
    createPushClient(${JSON.stringify({ keys: { sandbox: key, production: key }, ...client })})
      .send(${JSON.stringify(messages)})
      .then((answers) => console.log(JSON.stringify(answers)));
  `]);
  const ended = await sender.done;
  assert.strictEqual(ended.status, 0, describeRun({ ...ended, stderr: sender.stderr() }));

  return JSON.parse(sender.stdout());
}

describe('apns', () => {
  test('each message reaches the address of its environment over one connection there, and the answers come in the order of the messages', async (t) => {
    const minted = mintPushKey();
    // The first message is answered after the third, so an answer as it comes in would be out of order
    const third = Promise.withResolvers();
    const sandbox = await serverFor(t, async ({ device }) => {
      if (device === 'third') third.resolve();
      else await third.promise;
      return device === 'third' ? { status: 429, reason: 'TooManyRequests' } : { status: 200 };
    });
    const production = await serverFor(t, () => ({ status: 410, reason: 'Unregistered' }));

    const client = createPushClient({ keys: { sandbox: held(minted), production: held(minted, 'PRODKEY123') }, origins: { sandbox: sandbox.origin, production: production.origin } });
    const answers = await client.send([
      messageTo('first'),
      messageTo('second', { environment: 'production', topic: 'com.acme.watch' }),
      messageTo('third', { headers: { 'apns-priority': '5' } }),
    ]);

    assert.deepStrictEqual(answers, [
      { ok: true, refused: null, reason: null },
      { ok: false, refused: 'device', reason: 'Unregistered' },
      { ok: false, refused: null, reason: 'TooManyRequests' },
    ]);

    const seen = ({ method, device, topic, payload, connection }) => ({ method, device, topic, payload, connection });
    assert.deepStrictEqual(sandbox.requests.map(seen), ['first', 'third'].map((device) => (
      { method: 'POST', device, topic: 'com.acme.phone', payload: { aps: { alert: device } }, connection: 1 }
    )));
    assert.deepStrictEqual(production.requests.map(seen), [{ method: 'POST', device: 'second', topic: 'com.acme.watch', payload: { aps: { alert: 'second' } }, connection: 1 }]);
    // A message's own header wins over the one every alert has
    assert.deepStrictEqual(sandbox.requests.map(({ headers }) => [headers['apns-push-type'], headers['apns-priority']]), [['alert', '10'], ['alert', '5']]);
    // Each environment has a key of its own
    assert.deepStrictEqual([sandbox, production].map(({ requests }) => readPushToken(requests[0].token, minted.publicKey).keyId), [KEY_ID, 'PRODKEY123']);
  });

  test('a device Apple refuses is the device\'s, a refused key is the key\'s, and anything else is neither, the other messages sent all the same', async (t) => {
    const answers = {
      gone: { status: 410, reason: 'Unregistered' },
      wrong: { status: 400, reason: 'BadDeviceToken' },
      stranger: { status: 400, reason: 'DeviceTokenNotForTopic' },
      malformed: { status: 400, reason: 'BadPriority' },
      refused: { status: 403, reason: 'InvalidProviderToken' },
      // What a computer whose clock is far off gets, with a good key
      late: { status: 403, reason: 'ExpiredProviderToken' },
      busy: { status: 429, reason: 'TooManyRequests' },
      broken: { status: 500, reason: 'InternalServerError' },
      good: { status: 200 },
    };
    const sandbox = await serverFor(t, ({ device }) => answers[device]);
    const production = await serverFor(t, () => 'close');
    const minted = mintPushKey();
    const client = createPushClient({ keys: { sandbox: held(minted), production: held(minted) }, origins: { sandbox: sandbox.origin, production: production.origin } });

    const devices = Object.keys(answers);
    const [dropped, ...rest] = await client.send([messageTo('dropped', { environment: 'production' }), ...devices.map((device) => messageTo(device))]);

    const DEVICE = { ok: false, refused: 'device' };
    const NEITHER = { ok: false, refused: null };
    assert.deepStrictEqual(Object.fromEntries(devices.map((device, index) => [device, meaningOf(rest[index])])), {
      gone: DEVICE, wrong: DEVICE, stranger: DEVICE, malformed: NEITHER, refused: { ok: false, refused: 'key' }, late: NEITHER, busy: NEITHER, broken: NEITHER, good: { ok: true, refused: null },
    });
    assert.deepStrictEqual(rest.map(({ reason }) => reason), devices.map((device) => answers[device].reason ?? null));

    assert.deepStrictEqual(meaningOf(dropped), NEITHER);
    assert.ok(dropped.reason, 'a connection that closed says so');
  });

  // The first server takes the message and says nothing; the second never speaks at all
  test('a send to a server that never answers ends at its limit, and leaves the process nothing to wait for', async (t) => {
    const sandbox = await serverFor(t, () => 'silence');
    const sockets = [];
    const mute = net.createServer((socket) => sockets.push(socket.on('error', () => {})));
    await new Promise((resolve) => mute.listen(0, '127.0.0.1', resolve));
    t.after(() => {
      sockets.forEach((socket) => socket.destroy());
      mute.close();
    });

    const answers = await sendApart(
      { origins: { sandbox: sandbox.origin, production: `http://127.0.0.1:${mute.address().port}` }, timeoutMs: 200 },
      [messageTo('heard'), messageTo('unheard', { environment: 'production' })],
    );

    assert.deepStrictEqual(answers.map(meaningOf), [{ ok: false, refused: null }, { ok: false, refused: null }]);
    assert.ok(answers.every(({ reason }) => reason), JSON.stringify(answers));
    assert.deepStrictEqual(sandbox.requests.map(({ device }) => device), ['heard']);
  });

  // The system's own lookup cannot be ended, so an app that quits would wait for it. A lookup that
  // still runs asks again after some seconds, so one question of each kind shows the process went first
  test('a send whose name server never answers ends at its limit with the reason, and the lookup ends with it', async (t) => {
    const names = await nameServer(t, { answers: false });

    const [answer] = await sendApart({ origins: { sandbox: 'http://push.fixture.test' }, timeoutMs: 200 }, [messageTo('phone')], { names });

    assert.deepStrictEqual(meaningOf(answer), { ok: false, refused: null });
    assert.match(answer.reason, /no answer/);
    assert.deepStrictEqual(names.asked.sort(), ['A', 'AAAA']);
  });

  test('a send goes to the IPv4 address its name server gives, though the question for an IPv6 one is never answered', async (t) => {
    const server = await serverFor(t);
    const names = await nameServer(t, { answers: true });

    const answers = await sendApart({ origins: { sandbox: server.origin.replace('127.0.0.1', 'push.fixture.test') } }, [messageTo('phone')], { names });

    assert.deepStrictEqual(answers, [{ ok: true, refused: null, reason: null }]);
    assert.deepStrictEqual(server.requests.map(({ device }) => device), ['phone']);
    assert.deepStrictEqual(names.asked.sort(), ['A', 'AAAA']);
  });

  // A desktop app can be a new process for each notification, and Apple refuses new signatures that come too often
  test('a signature an earlier process kept is used for 45 minutes, and after that, or for another key, a new one is made and kept', async (t) => {
    const server = await serverFor(t);
    const env = ownEnv({ OMEGA_HOME: mkTmp('omega-apns-home-') });
    const [minted, another] = [mintPushKey(), mintPushKey()];
    const start = Date.UTC(2030, 0, 1);

    /** One send by a process of its own, <minutes> after the first, answering the signature it used. */
    const sentAt = async (minutes, key = held(minted)) => {
      const client = createPushClient({ keys: { sandbox: key }, origins: { sandbox: server.origin }, now: () => start + minutes * MINUTE, signed: computerPushKeys('acme-co', { env }).signed });
      await client.send([messageTo('phone')]);
      return server.requests.at(-1).token;
    };

    const first = await sentAt(0);
    assert.deepStrictEqual(readPushToken(first, minted.publicKey), { alg: 'ES256', keyId: KEY_ID, teamId: TEAM_ID, issuedAt: start / 1000, valid: true });
    assert.strictEqual(await sentAt(44), first);

    const second = await sentAt(46);
    assert.notStrictEqual(second, first);
    assert.strictEqual(await sentAt(47), second, 'the new one was kept in its place');

    const other = await sentAt(48, held(another, 'OTHERKEY12'));
    assert.deepStrictEqual(readPushToken(other, another.publicKey), { alg: 'ES256', keyId: 'OTHERKEY12', teamId: TEAM_ID, issuedAt: start / 1000 + 48 * 60, valid: true });
    assert.strictEqual(await sentAt(49, held(another, 'OTHERKEY12')), other);
  });
});
