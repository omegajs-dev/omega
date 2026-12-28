/**
 * The one module that knows Apple's push service (APNs): it signs with a push key and sends
 * over node:http2. Whatever Apple or the network does is an answer, never an error, and a send
 * that ran out of time holds nothing open, its name lookup included: an app that quits would
 * wait for it.
 *
 * `createPushClient` sends to one topic and environment for each message; `createPushSender` is
 * `omega.push` around it, the same on a backend and in a desktop app. Which key is whose, and
 * where it is kept, is push-keys.js. The contract: docs/desktop/push.md.
 */

const { createHash } = require('node:crypto');
const dns = require('node:dns');
const http2 = require('node:http2');
const net = require('node:net');
const tls = require('node:tls');
const { setTimeout: sleep } = require('node:timers/promises');

const { signJwt } = require('./jwt.js');
const { mapLimited } = require('./map-limited.js');

// Apple's two addresses, by push environment
const APPLE_ORIGINS = {
  sandbox: 'https://api.sandbox.push.apple.com',
  production: 'https://api.push.apple.com',
};

// How long one signature is used: Apple wants a new one no more than every 20 minutes and no less than every hour
const SIGNATURE_MS = 45 * 60 * 1000;

// How many messages wait for an answer at once on one connection
const AT_ONCE = 100;

// How long a message waits for its answer
const TIMEOUT_MS = 10 * 1000;

const DEFAULT_HEADERS = { 'apns-push-type': 'alert', 'apns-priority': '10' };

// The answers that say the device's address is no good, beside every 410
const DEVICE_REFUSALS = ['BadDeviceToken', 'DeviceTokenNotForTopic'];

// The one 403 that is about the time in the signature: the clock of whoever sends is far off, and the key may be good
const CLOCK_REFUSAL = 'ExpiredProviderToken';

// The errors with which the name servers say they do not know a name
const NAME_UNKNOWN = [dns.NOTFOUND, dns.NODATA];

// How long an IPv4 address waits for the IPv6 ones: some networks never answer for those
const LOOKUP_GRACE_MS = 50;

const answerOf = (fields) => ({ ok: false, refused: null, reason: null, ...fields });

/**
 * A place for the signatures of one process.
 * @returns {{ read: function(): object|null, write: function(object): void }}
 */
function inMemory() {
  let kept = null;

  return { read: () => kept, write: (value) => { kept = value; } };
}

/**
 * The addresses the name servers have for a name, both kinds asked at once.
 * @param {object} resolver - Node's resolver, which whoever made it can cancel.
 * @param {string} hostname - The name.
 * @param {number} ipv4WaitMs - How long an IPv6 address waits for the IPv4 ones: many computers
 *   get through over IPv4 alone.
 * @returns {Promise<Array<{ address: string, family: number }>>} IPv4 first.
 * @throws {AggregateError} When neither kind has one: both errors.
 */
async function addressesOf(resolver, hostname, ipv4WaitMs) {
  const found = [];
  const ask = async (family, answer) => {
    const addresses = await answer;
    // Node takes an answer that holds another name alone for an empty list, and no error
    if (addresses.length === 0) {
      throw Object.assign(new Error(`no IPv${family} address for ${hostname}`), { code: dns.NODATA });
    }

    found.push(...addresses.map((address) => ({ address, family })));
  };
  const asked = [ask(4, resolver.resolve4(hostname)), ask(6, resolver.resolve6(hostname))];

  await Promise.any(asked);
  const waitMs = found[0].family === 4 ? LOOKUP_GRACE_MS : ipv4WaitMs;
  await Promise.race([Promise.allSettled(asked), sleep(waitMs, undefined, { ref: false })]);

  return found.sort((a, b) => a.family - b.family);
}

/**
 * A name lookup the signal can end. The system's own cannot be, so it is asked only for a name
 * the name servers answered they do not know, and for one with no dot (`localhost`), which is
 * never theirs.
 * @param {AbortSignal} signal - Ends the lookup.
 * @param {number} ipv4WaitMs - As addressesOf takes it.
 * @returns {function} The `lookup` option of a connection.
 */
function lookupUntil(signal, ipv4WaitMs) {
  return async (hostname, options, callback) => {
    if (!hostname.includes('.')) return dns.lookup(hostname, options, callback);

    const resolver = new dns.promises.Resolver();
    signal.addEventListener('abort', () => resolver.cancel(), { once: true });

    let addresses;
    try {
      addresses = await addressesOf(resolver, hostname, ipv4WaitMs);
    } catch (error) {
      // Any but the two answers' own errors is told as it is
      const fault = error instanceof AggregateError ? error.errors.find(({ code }) => !NAME_UNKNOWN.includes(code)) : error;
      return fault ? callback(fault) : dns.lookup(hostname, options, callback);
    } finally {
      resolver.cancel();
    }

    return options.all ? callback(null, addresses) : callback(null, addresses[0].address, addresses[0].family);
  };
}

/**
 * The socket of a connection, made here so that whoever made it can end it at any moment.
 * @param {string} origin - The address, scheme and host.
 * @param {function} lookup - The `lookup` option.
 * @returns {import('node:net').Socket}
 */
function openSocket(origin, lookup) {
  const { protocol, hostname: host, port } = new URL(origin);
  if (protocol === 'http:') return net.connect({ host, port: port || 80, lookup });

  return tls.connect({ host, port: port || 443, lookup, servername: net.isIP(host) ? undefined : host, ALPNProtocols: ['h2'] });
}

/**
 * One connection, for every message of one call to one environment.
 * @param {string} origin - The address, scheme and host.
 * @param {number} timeoutMs - How long a message waits for its answer.
 * @returns {{ post: function(object, string): Promise<{ status: number, text: string }>, close: function(): void }}
 *   `post` throws when no answer came; `close` leaves nothing open.
 */
function openConnection(origin, timeoutMs) {
  const ended = new AbortController();
  const socket = openSocket(origin, lookupUntil(ended.signal, timeoutMs / 2));
  const session = http2.connect(origin, { createConnection: () => socket });
  const noAnswer = new Error(`no answer in ${timeoutMs / 1000} seconds`);
  let fault = null;
  let answeredAt = 0;

  const close = () => {
    ended.abort();
    session.destroy();
    // A session leaves a socket that is still connecting to try on, for over a minute
    socket.destroy();
  };
  session.on('error', (error) => { fault = fault || error; });

  const post = (headers, body) => new Promise((resolve, reject) => {
    if (session.destroyed) throw fault || new Error('the connection is closed');

    const sentAt = performance.now();
    const answer = { status: 0, text: '' };
    const request = session.request(headers);
    const limit = setTimeout(() => {
      reject(noAnswer);
      request.close(http2.constants.NGHTTP2_CANCEL);
      if (answeredAt > sentAt) return;

      // Nothing at all came back all that time, so none of the other messages waits for it
      fault = fault || noAnswer;
      close();
    }, timeoutMs);

    request.setEncoding('utf8');
    request.on('response', (received) => {
      answer.status = received[':status'];
      answeredAt = performance.now();
    });
    request.on('data', (chunk) => { answer.text += chunk; });
    request.on('end', () => answer.status && resolve(answer));
    request.on('error', (error) => reject(fault || error));
    request.on('close', () => {
      clearTimeout(limit);
      reject(fault || new Error('the connection closed with no answer'));
    });
    request.end(body);
  });

  return { post, close };
}

/** Apple's word for a refusal, else the status when its answer holds none. */
function reasonOf({ status, text }) {
  try {
    return JSON.parse(text).reason || `status ${status}`;
  } catch {
    return `status ${status}`;
  }
}

/** What an answer that is no 200 refuses: the device's address, the key, or neither. */
function refusedBy(status, reason) {
  if (status === 410 || (status === 400 && DEVICE_REFUSALS.includes(reason))) return 'device';

  return status === 403 && reason !== CLOCK_REFUSAL ? 'key' : null;
}

/**
 * A client that sends with the push keys it is given.
 * @param {object} options
 * @param {Object<string, object>} options.keys - `{ key, keyId, teamId }` of each environment, or `{ missing }`, why there is none.
 * @param {Object<string, string>} [options.origins] - The address of each environment (default: Apple's).
 * @param {number} [options.timeoutMs] - How long a message waits for its answer.
 * @param {function(): number} [options.now] - The clock, in ms.
 * @param {{ read: function, write: function }} [options.signed] - Where the signatures are kept from
 *   one process to the next (default: in this client's memory).
 * @returns {{ send: function }} `send` takes a list of `{ device, topic, environment, payload, headers }`,
 *   answers `{ ok, refused, reason }` each, and never throws.
 */
function createPushClient({ keys, origins = APPLE_ORIGINS, timeoutMs = TIMEOUT_MS, now = Date.now, signed = inMemory() }) {
  /** The signature of an environment's key: the kept one while it is young and this very key made it. */
  function signatureOf(environment) {
    const { key, keyId, teamId } = keys[environment];
    const signedBy = createHash('sha256').update(JSON.stringify([key, keyId, teamId])).digest('hex');
    const time = now();
    const kept = signed.read() || {};
    const last = kept[environment];
    const age = last && last.signedBy === signedBy ? time - last.issuedAt : -1;
    if (age >= 0 && age < SIGNATURE_MS) return last.token;

    const token = signJwt({ alg: 'ES256', kid: keyId }, { iss: teamId, iat: Math.floor(time / 1000) }, key);
    signed.write({ ...kept, [environment]: { token, issuedAt: time, signedBy } });

    return token;
  }

  /** The answers to the messages of one environment, over one connection. */
  async function sendTo(environment, messages) {
    const held = keys[environment];
    if (!held || held.missing) {
      return messages.map(() => answerOf({ reason: held?.missing || `no ${environment} push key` }));
    }

    let connection = null;
    try {
      if (!origins[environment]) throw new Error(`no address for ${environment}`);
      const token = signatureOf(environment);
      connection = openConnection(origins[environment], timeoutMs);

      return await mapLimited(messages, AT_ONCE, ({ device, topic, payload, headers }) => connection.post({
        'apns-topic': topic,
        ...DEFAULT_HEADERS,
        ...headers,
        ':method': 'POST',
        ':path': `/3/device/${encodeURIComponent(device)}`,
        authorization: `bearer ${token}`,
      }, JSON.stringify(payload)).then(judge, failed));
    } catch (error) {
      return messages.map(() => failed(error));
    } finally {
      if (connection) connection.close();
    }
  }

  return {
    async send(messages) {
      const answers = new Array(messages.length);
      const groups = Map.groupBy(messages.keys(), (index) => messages[index].environment);

      await Promise.all([...groups].map(async ([environment, indexes]) => {
        const got = await sendTo(environment, indexes.map((index) => messages[index]));
        indexes.forEach((index, place) => { answers[index] = got[place]; });
      }));

      return answers;
    },
  };
}

/** Apple's answer to one message, as a caller gets it. */
function judge(answer) {
  if (answer.status === 200) return answerOf({ ok: true });

  const reason = reasonOf(answer);
  return answerOf({ refused: refusedBy(answer.status, reason), reason });
}

/** What a caller gets for a message no answer came for. */
function failed(error) {
  // A failed connection is the cause of the request's error, and one over several addresses
  // has a code and no message
  const { message, code } = error.cause || error;

  return answerOf({ reason: message || code });
}

/**
 * Where a message goes: the app and the environment it names, or the only ones there are.
 * @param {{ app?: string, environment?: string }} message
 * @param {Array<{ bundleId: string, push: string[] }>} apps - The apps this sender sends to.
 * @returns {{ topic: string, environment: string }}
 * @throws {Error} When what it names leaves none of them, or more than one.
 */
function addressOf({ app, environment }, apps) {
  const choices = apps.flatMap(({ bundleId, push }) => push.map((name) => ({ topic: bundleId, environment: name })));
  if (choices.length === 0) {
    throw new Error('omega.push.send: this brand sends to no app from here. List it with `push` and `pushFrom` in certificates.providers.apple.apps');
  }

  const fits = choices.filter((choice) => (!app || choice.topic === app) && (!environment || choice.environment === environment));
  if (fits.length === 1) return fits[0];

  const listed = choices.map((choice) => `${choice.topic} (${choice.environment})`).join(', ');
  throw new Error(`omega.push.send: a message names its \`app\` and \`environment\` where there is more than one, and only what is listed. This one names ${JSON.stringify({ app, environment })}; there is ${listed}`);
}

/**
 * `omega.push`, for one place that sends.
 * @param {object} options
 * @param {function(): object[]} options.apps - The apps this sender sends to, read at each call.
 * @param {function(string): object} options.keyOf - The key of an environment, or `{ missing }`, why there is none here.
 * @param {function(): boolean} options.isCapturing - Whether this run holds back what would reach a phone.
 * @param {{ read: function, write: function }} [options.signed] - As createPushClient takes it, shared by every call.
 * @returns {{ send: function }}
 */
function createPushSender({ apps, keyOf, isCapturing, signed = inMemory() }) {
  return {
    /**
     * Send one message, or a list.
     * @param {object|object[]} messages - `{ device, payload, app, environment, headers }` each: `device` the
     *   phone's address, `payload` Apple's own JSON. `app` and `environment` only where there is more than one.
     * @param {object} [options]
     * @param {number} [options.timeoutMs] - How long a message waits for its answer.
     * @param {Object<string, string>} [options.origins] - Another address for each environment. A testing run sends there too.
     * @returns {Promise<Array<{ ok: boolean, refused: 'device'|'key'|null, reason: string|null, captured?: boolean }>>}
     *   One for each message, in their order. `captured`: a testing run, and nothing was sent.
     * @throws {Error} Before anything is sent: a message that leaves more than one app or environment, or none.
     */
    async send(messages, { timeoutMs, origins } = {}) {
      const sent = [messages].flat().map((message) => ({ ...message, ...addressOf(message, apps()) }));
      if (!origins && isCapturing()) return sent.map(() => answerOf({ captured: true }));

      const keys = Object.fromEntries([...new Set(sent.map(({ environment }) => environment))].map((environment) => [environment, keyOf(environment)]));
      return createPushClient({ keys, origins, timeoutMs, signed }).send(sent);
    },
  };
}

module.exports = { APPLE_ORIGINS, SIGNATURE_MS, AT_ONCE, createPushClient, createPushSender };
