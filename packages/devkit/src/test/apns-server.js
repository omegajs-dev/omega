/**
 * Apple's push service for a suite that sends: a real HTTP/2 server of the case's own on a
 * loopback port, which keeps each request and answers as the case says. With it a push key made
 * for one case, and the reader of the signature a request carries.
 */
const http2 = require('node:http2');
const { generateKeyPairSync, verify } = require('node:crypto');

/**
 * A push key as Apple hands one over, and the half that checks what it signed.
 * @returns {{ key: string, publicKey: object }} `key` is the text of the `.p8`.
 */
function mintPushKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });

  return { key: privateKey.export({ type: 'pkcs8', format: 'pem' }).trim(), publicKey };
}

/** One part of a JWT, read. */
const partOf = (token, index) => JSON.parse(Buffer.from(token.split('.')[index], 'base64url').toString());

/**
 * What a request's signature says, and whether that key made it.
 * @param {string} token - The JWT of a request (`requests[n].token`).
 * @param {object} publicKey - mintPushKey()'s.
 * @returns {{ alg: string, keyId: string, teamId: string, issuedAt: number, valid: boolean }} `issuedAt` in seconds.
 */
function readPushToken(token, publicKey) {
  const [header, claims, signature] = token.split('.');
  const { alg, kid } = partOf(token, 0);
  const { iss, iat } = partOf(token, 1);
  const valid = verify('sha256', Buffer.from(`${header}.${claims}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'));

  return { alg, keyId: kid, teamId: iss, issuedAt: iat, valid };
}

/**
 * Start the server.
 * @param {function(object): object|string|Promise<object|string>} [answer] - What a request gets: Apple's
 *   `{ status, reason }`, `'close'` for a connection that drops, or `'silence'` for no answer at all.
 * @returns {Promise<{ origin: string, requests: object[], close: function(): Promise<void> }>} `requests` in the
 *   order they came, each `{ method, device, topic, headers, payload, token, keyId, connection }`, `keyId` the key that
 *   signed it and `connection` counted from 1.
 */
async function apnsServer(answer = () => ({ status: 200 })) {
  const requests = [];
  const sessions = [];
  const server = http2.createServer();

  server.on('session', (session) => {
    sessions.push(session);
    session.on('error', () => {});
  });

  const reply = async (stream, headers, body) => {
    const token = headers.authorization.replace(/^bearer /i, '');
    const request = {
      method: headers[':method'],
      device: headers[':path'].replace('/3/device/', ''),
      topic: headers['apns-topic'],
      headers: { ...headers },
      payload: JSON.parse(body),
      token,
      keyId: partOf(token, 0).kid,
      connection: sessions.indexOf(stream.session) + 1,
    };
    requests.push(request);

    const said = await answer(request);
    if (said === 'silence' || stream.destroyed) return;
    if (said === 'close') {
      stream.session.destroy();
      return;
    }
    stream.respond({ ':status': said.status });
    stream.end(said.reason ? JSON.stringify({ reason: said.reason }) : '');
  };

  server.on('stream', (stream, headers) => {
    let body = '';
    stream.setEncoding('utf8');
    // A client that gave up is the client's matter
    stream.on('error', () => {});
    stream.on('data', (chunk) => { body += chunk; });
    stream.on('end', () => reply(stream, headers, body));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    requests,
    close: () => new Promise((resolve) => {
      server.close(() => resolve());
      sessions.forEach((session) => session.destroy());
    }),
  };
}

module.exports = { apnsServer, mintPushKey, readPushToken };
