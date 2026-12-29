/**
 * Test: the response line the route logger writes.
 *
 * `GET /omega/user` answers the whole user record: every connected account's
 * `connections.<provider>.<id>.token` (access and refresh) plus `api.privateKey`,
 * and whose record it is. The logged line carries no credential, and names the person
 * by id alone.
 *
 * The redaction is pure, so it runs here directly. The wiring runs as one real
 * request on a local server, answered by a real Context, and as the whole route.
 */
const redaction = require('../../../dist/omega/helpers/log-redaction.js');
const Context = require('../../../dist/omega/context.js');
const { bootOmega } = require('../../lib/_boot-omega.js');
const { serveOnce } = require('../../lib/_handler-cases.js');
const { ownBackend, recordLines, assertNoneHolds } = require('../../lib/_request-lines.js');
const assert = require('node:assert/strict');
const { describe, test, captureWrites } = require('@omega.js/backend/test');

const { redactResponseForLog } = redaction;

// The credentials the reported line printed, in the shapes the user record
// carries them.
const TWITCH_ACCESS = 'tw_access_796_live_token_value';
const TWITCH_REFRESH = 'tw_refresh_796_live_token_value';
const YOUTUBE_ACCESS = 'yt_access_796_live_token_value';
const KICK_TOKEN = 'kick_796_bare_string_token_value';
const PRIVATE_KEY = 'sk_live_796_private_key_value';

// What the line is FOR: the ids that make a response trace readable, the
// person's own and the linked account's.
const UID = 'uid-796';
const ACCOUNT_ID = '796796';

// Whose record it is, which the line says by the id alone.
const EMAIL = 'user-796@example.com';
const DISPLAY_NAME = 'OmegaStreamer796';

// The user record `GET /omega/user` answers, trimmed to the branches that
// matter: two connected providers, the API credential, the id the line has to
// keep, and the address it must not.
function userRecord(overrides) {
  return Object.assign({
    id: UID,
    email: EMAIL,
    api: { clientId: 'client-796', privateKey: PRIVATE_KEY },
    connections: {
      twitch: {
        796796: {
          type: 'oauth2',
          token: { access_token: TWITCH_ACCESS, refresh_token: TWITCH_REFRESH, expires_in: 14400 },
          profile: { displayName: DISPLAY_NAME, id: ACCOUNT_ID },
        },
      },
      youtube: {
        'yt-796': {
          type: 'oauth2',
          token: { access_token: YOUTUBE_ACCESS },
        },
      },
      // A provider whose `token` is the credential STRING itself, not a pair.
      kick: {
        'kick-796': {
          type: 'oauth2',
          token: KICK_TOKEN,
        },
      },
    },
  }, overrides);
}

// Everything the redacted response could possibly emit, as one string: the
// leak test is "does the credential appear anywhere in what gets logged".
function serialize(value) {
  return JSON.stringify(value);
}

/**
 * One real request a real Context answers with `respond(...args)`: the one line the
 * leak was about, as the process printed it, and what the caller got on the wire.
 */
async function respondWith(t, ...args) {
  const instance = bootOmega();
  const writes = captureWrites(t);
  const sent = await serveOnce((req, res) => {
    new Context(instance, { req, res }, { functionName: 'response-log' }).respond(...args);
  }, '/user');
  writes.stop();

  const printed = [...writes.stdout, ...writes.stderr].join('').split('\n');

  return { line: printed.find((entry) => entry.includes('Sending response')) || '(no Sending response line)', sent };
}

describe('Response log redaction: no credential reaches the Sending response line', () => {
  test('no-connection-token-or-private-key-reaches-the-response-line', async () => {
    const logged = serialize(redactResponseForLog(userRecord()));

    for (const secret of [TWITCH_ACCESS, TWITCH_REFRESH, YOUTUBE_ACCESS, KICK_TOKEN, PRIVATE_KEY]) {
      assert.strictEqual(logged.includes(secret), false, `a credential leaked into the response line: ${logged}`);
    }

    assert.strictEqual(logged.includes(DISPLAY_NAME), false, `the linked account's name reached the response line: ${logged}`);
    assert.strictEqual(logged.includes(`"id":"${ACCOUNT_ID}"`), true, `the connection profile was dropped: ${logged}`);
    assert.strictEqual(logged.includes(UID), true, `the caller's id was dropped: ${logged}`);
    assert.strictEqual(logged.includes('***'), true, `nothing was rendered as redacted: ${logged}`);
  });

  test('an-address-and-what-stands-under-a-name-or-phone-key-print-as-stars-at-any-depth', async () => {
    // An address is known by its value, wherever it stands, and a name or a
    // number by the key above it, whatever shape stands there.
    const redacted = redactResponseForLog({
      id: UID,
      auth: { uid: UID, email: EMAIL },
      recipients: ['Someone.Else@example.com', UID],
      personal: { name: { first: 'Ann' }, telephone: { countryCode: 1, national: 5550102030 } },
      orders: [{ firstName: 'Ann', lastName: 'Lee', phone: '+1 555 010 2030', telephone: 5550102030, total: 12 }],
    });

    assert.deepStrictEqual(redacted, {
      id: UID,
      auth: { uid: UID, email: '***' },
      recipients: ['***', UID],
      personal: '***',
      orders: [{ firstName: '***', lastName: '***', phone: '***', telephone: '***', total: 12 }],
    });
  });

  test('a-name-beside-an-address-prints-as-stars-and-any-other-name-stays', async () => {
    // `name` alone does not say whose it is: the address beside it makes it a
    // person's, and a product's is what the line is read for.
    const redacted = redactResponseForLog({
      contact: { email: EMAIL, name: 'Ann Lee' },
      product: { id: 'premium', name: 'Premium' },
    });

    assert.deepStrictEqual(redacted, {
      contact: { email: '***', name: '***' },
      product: { id: 'premium', name: 'Premium' },
    });
  });

  test('redaction-never-mutates-the-response', async () => {
    // The response object is what res.json sends next, so a redaction that
    // wrote through would ship redacted tokens to the caller.
    const response = userRecord();
    const before = JSON.parse(serialize(response));

    redactResponseForLog(response);

    assert.deepStrictEqual(response, before, 'the response object was mutated');
    assert.strictEqual(response.connections.twitch['796796'].token.access_token, TWITCH_ACCESS, 'a connection token was rewritten');
    assert.strictEqual(response.connections.kick['kick-796'].token, KICK_TOKEN, 'a string connection token was rewritten');
    assert.strictEqual(response.api.privateKey, PRIVATE_KEY, 'the private key was rewritten');
  });

  test('a-non-object-response-passes-through', async () => {
    // The error path stringifies a message string, and a route may answer
    // nothing at all. One line shape means both route through here.
    assert.strictEqual(redactResponseForLog('Not found (omega/404)'), 'Not found (omega/404)');
    assert.strictEqual(redactResponseForLog(null), null);
    assert.strictEqual(redactResponseForLog(undefined), undefined);
    assert.strictEqual(redactResponseForLog(204), 204);
  });

  test('an-array-response-is-walked', async () => {
    // A list route answers records, so the walk cannot stop at the root.
    const logged = serialize(redactResponseForLog([
      userRecord({ id: 'uid-796-a' }),
      { id: 'uid-796-b', api: { privateKey: PRIVATE_KEY } },
    ]));

    assert.strictEqual(logged.includes(TWITCH_ACCESS), false, `a credential leaked from an array item: ${logged}`);
    assert.strictEqual(logged.includes(PRIVATE_KEY), false, `a credential leaked from an array item: ${logged}`);
    assert.strictEqual(logged.includes('uid-796-b'), true, `an array item was dropped: ${logged}`);
  });

  test('a-credential-key-matches-whatever-its-case-or-separators', async () => {
    // A key is matched lower-cased with `-` and `_` stripped, so the camel
    // and snake spellings of one field are one key. `signInToken` is the
    // admin custom token `POST /special/electron-client` answers with.
    const secrets = {
      webhook_secret: 'whsec_796_signing_value',
      ClientSecret: 'cs_796_client_secret_value',
      Access_Token: 'at_796_snake_token_value',
      accessToken: 'at_796_camel_token_value',
      private_key: 'pk_796_snake_private_key_value',
      sessionCookie: 'sc_796_session_cookie_value',
      signInToken: 'st_796_sign_in_token_value',
      password: 'pw_796_password_value',
    };
    const redacted = redactResponseForLog(Object.assign({ message: 'ok' }, secrets));
    const logged = serialize(redacted);

    for (const [key, value] of Object.entries(secrets)) {
      assert.strictEqual(logged.includes(value), false, `${key} leaked: ${logged}`);
    }

    assert.strictEqual(redacted.message, 'ok', `a non-credential field was dropped: ${logged}`);
    assert.strictEqual(redacted.webhook_secret, '***alue (23 chars)', logged);
  });

  test('an-empty-credential-still-reads-as-empty', async () => {
    // "No token stored" is the diagnostic the line exists for, so a null or
    // a missing credential says so instead of claiming a redacted object.
    const redacted = redactResponseForLog({ token: null, refreshToken: undefined, hasPassword: true, tokenCount: 3 });

    assert.strictEqual(redacted.token, null, serialize(redacted));
    assert.strictEqual(redacted.refreshToken, undefined, serialize(redacted));
    // A flag or a count under a credential-shaped name is not a secret.
    assert.strictEqual(serialize(redacted), '{"token":null,"hasPassword":true,"tokenCount":3}', serialize(redacted));
  });

  test('a-value-that-serializes-itself-keeps-its-json-shape', async () => {
    // The copy walks own properties, and a Date has none, so a walked Date
    // logged as `{}`. Anything carrying `toJSON` is walked through it, which
    // is what JSON.stringify would have shown anyway.
    const created = new Date('2026-09-04T12:00:00.000Z');
    const redacted = redactResponseForLog({ metadata: { created }, buffer: Buffer.from('796') });

    assert.strictEqual(redacted.metadata.created, '2026-09-04T12:00:00.000Z', serialize(redacted));
    assert.strictEqual(redacted.buffer.type, 'Buffer', serialize(redacted));
  });

  test('the-real-respond-logs-a-redacted-line-and-sends-the-original', async (t) => {
    // The line is redacted and the body on the wire is untouched, which is
    // the whole point of copying rather than rewriting.
    const { line, sent } = await respondWith(t, userRecord());

    for (const secret of [TWITCH_ACCESS, TWITCH_REFRESH, YOUTUBE_ACCESS, KICK_TOKEN, PRIVATE_KEY]) {
      assert.strictEqual(line.includes(secret), false, `a credential leaked into the response line: ${line}`);
    }

    assert.strictEqual(line.includes(EMAIL), false, `the address reached the response line: ${line}`);
    assert.strictEqual(line.includes(UID), true, `the line lost its trace value: ${line}`);
    assert.strictEqual(sent.status, 200);
    assert.deepStrictEqual(JSON.parse(sent.text), userRecord(), 'the caller received a rewritten body');
  });

  test('a-connected-account-and-a-picture-print-as-stars-and-the-answer-is-whole', async (t) => {
    const answer = {
      identity: { id: ACCOUNT_ID, username: 'ann_reader', picture: 'https://site.test/connected.jpg' },
      profile: { photoURL: 'https://site.test/ann.jpg', emailVerified: true },
    };

    const { line, sent } = await respondWith(t, answer);

    assert.ok(line.endsWith('Sending response (200): {"identity":"***","profile":{"photoURL":"***","emailVerified":true}}'), line);
    assert.deepStrictEqual(JSON.parse(sent.text), answer);
  });

  test('the-real-respond-error-path-logs-and-sends-the-same-string', async (t) => {
    // The error path stringifies a message, so the same call runs a string
    // through the same function: string in, string out, one line shape.
    const { line, sent } = await respondWith(t, 'Connection refresh failed', { code: 400 });

    assert.strictEqual(sent.status, 400);
    assert.match(sent.text, /^Connection refresh failed/, `the caller received a rewritten body: ${sent.text}`);
    assert.strictEqual(line.includes(`Sending response (400): ${JSON.stringify(sent.text)}`), true, `the line carries the very string sent: ${line}`);
  });
});

describe('An answer that names a person by address', () => {
  /**
   * One real request that `answer(ctx)` answers: what the caller got, and every line written.
   * A redirect ends at `/portal`, which answers the address it was asked at.
   */
  async function answered(t, answer) {
    const instance = bootOmega();
    const written = recordLines(t);
    const sent = await serveOnce((req, res) => {
      if (req.path === '/portal') return res.end(req.originalUrl);

      return answer(new Context(instance, { req, res }, { functionName: 'response-log' }));
    }, '/start');

    return { ...sent, lines: written().lines };
  }

  /** The one line that holds `part`. */
  const lineWith = (lines, part) => lines.find((line) => line.includes(part)) || `(no line holds ${part}): ${lines.join('\n')}`;

  test('a redirect: its line hides the percent-encoded address, and the browser is sent to it', async (t) => {
    const address = '/portal?email=quentin.featherstone%40example.com&page=2';

    const { text, lines } = await answered(t, (ctx) => ctx.redirect(address));

    assert.strictEqual(text, address);
    assert.match(lineWith(lines, 'Redirecting (302)'), /\*\*\*/);
    assertNoneHolds(lines, ['quentin', 'featherstone']);
  });

  test('a refusal: neither the line of the fault, its stack among it, nor the line of the answer holds it', async (t) => {
    const refusal = 'There is an account for quentin.featherstone@example.com already';

    const { status, text, lines } = await answered(t, (ctx) => ctx.respond(refusal, { code: 409 }));

    assert.strictEqual(status, 409);
    assert.ok(text.startsWith(refusal), `the caller reads the address: ${text}`);
    assert.match(lineWith(lines, 'Client error (409)'), /There is an account for \*\*\* already[^]*\n +at /);
    assertNoneHolds(lines, ['quentin', 'featherstone']);
  });
});

describe('A signed-in person who asks for their own record, the whole request', () => {
  test('its-lines-hold-the-id-and-no-address-name-or-phone-number-and-the-answer-is-the-record', async (t) => {
    const email = 'quentin.featherstone@example.com';
    // As the tokenize route stores them: Google's own claims, and what a
    // provider of the brand's own answers
    const connections = {
      google: { 'google-1': { type: 'oauth2', identity: { id: 'google-1', sub: 'google-1', email, name: 'Quentin Featherstone', given_name: 'Quentin', family_name: 'Featherstone' } } },
      acme: { 'acme-1': { type: 'oauth2', identity: { id: 'acme-1', displayName: 'Quentin Featherstone' } } },
    };
    const person = {
      auth: { uid: UID, email },
      personal: { name: { first: 'Quentin', last: 'Featherstone' }, telephone: { countryCode: 1, national: 5550102030 } },
      api: { clientId: 'client-796', privateKey: PRIVATE_KEY },
      connections,
    };
    const { ask } = await ownBackend(t, { docs: { [`users/${UID}`]: person } });

    const { status, text, lines } = await ask({ path: '/omega/user', key: PRIVATE_KEY });

    assert.strictEqual(status, 200, text);
    const { auth, personal, api, connections: linked } = JSON.parse(text).user;
    assert.deepStrictEqual([auth.uid, auth.email, api.privateKey, linked], [UID, email, PRIVATE_KEY, connections]);
    assert.deepStrictEqual([personal.name.first, personal.name.last, personal.telephone], ['Quentin', 'Featherstone', person.personal.telephone]);
    assert.ok(lines.some((line) => line.includes(UID)), `a line holds the id: ${lines.join('\n')}`);
    assertNoneHolds(lines, ['quentin', 'featherstone', '5550102030', PRIVATE_KEY]);
  });
});
