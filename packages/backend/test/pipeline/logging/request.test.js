/**
 * Test: the request + headers lines the request pipeline logs.
 *
 * Every credential the authenticator reads arrives on one of these two channels: an API
 * key in `Authorization: Bearer <api.privateKey>`, the admin key in its own header, an
 * ID token in the `__session` cookie, and `data.apiKey` / `data.authenticationToken` in
 * the payload. Logged raw, each one is a live credential in Cloud Logging.
 *
 * The redaction is pure (a headers/data object in, a copy out), so it runs here directly.
 * What a route says of its own body is one whole request through the pipeline.
 */
const redaction = require('../../../dist/omega/helpers/log-redaction.js');
const pipeline = require('../../../dist/omega/pipeline.js');
const assert = require('node:assert/strict');
const { describe, test, writeTree } = require('@omega.js/backend/test');
const { bootOmega } = require('../../lib/_boot-omega.js');
const { serveOnce } = require('../../lib/_handler-cases.js');
const { recordLines, assertNoneHolds, assertRequestLineHolds } = require('../../lib/_request-lines.js');

const { redactHeadersForLog, redactDataForLog, describeBodyForLog } = redaction;

// The credentials, in the shapes the authenticator accepts them.
const PRIVATE_KEY = 'sk_live_275_private_key_value';
const ADMIN_KEY = 'omega_admin_275_key_value';
const SESSION_JWT = 'eyJhbGciOiJSUzI1NiJ9.session-275-payload.signature-275';
const EDGE_KEY = 'omega_edge_275_key_value';

// Everything a redacted channel could possibly emit, as one string: the leak
// test is "does the credential appear anywhere in what gets logged".
function serialize(value) {
  return JSON.stringify(value);
}

describe('Pipeline request log redaction: no credential reaches a log line', () => {
  test('the-bearer-api-key-never-reaches-the-headers-line', async () => {
    // The reported case: API-key auth arrives as a bearer header, so the
    // headers line carried a live `api.privateKey` on every API request.
    const logged = serialize(redactHeadersForLog({
      authorization: `Bearer ${PRIVATE_KEY}`,
      'content-type': 'application/json',
    }));

    assert.strictEqual(logged.includes(PRIVATE_KEY), false, `the API key leaked into the headers line: ${logged}`);
    assert.strictEqual(logged.includes('application/json'), true, `a non-credential header was dropped: ${logged}`);
  });

  test('every-credential-header-the-authenticator-reads-is-redacted', async () => {
    // The admin key and the __session cookie are the other two header
    // lanes context/authenticate.js reads: the same class of live credential.
    // The key of the brand's zone is one too, on a line written before the Context takes it off.
    const logged = serialize(redactHeadersForLog({
      'omega-admin-key': ADMIN_KEY,
      cookie: `__session=${SESSION_JWT}; theme=dark`,
      'omega-edge-key': EDGE_KEY,
    }));

    assert.strictEqual(logged.includes(ADMIN_KEY), false, `the admin key leaked into the headers line: ${logged}`);
    assert.strictEqual(logged.includes(SESSION_JWT), false, `the session token leaked into the headers line: ${logged}`);
    assert.strictEqual(logged.includes(EDGE_KEY), false, `the edge key leaked into the headers line: ${logged}`);
  });

  test('the-payload-credential-channels-are-redacted', async () => {
    // The body/query lanes: `apiKey` and `authenticationToken` land in
    // ctx.request.data, which the request line stringifies whole.
    const logged = serialize(redactDataForLog({
      apiKey: PRIVATE_KEY,
      authenticationToken: SESSION_JWT,
      message: 'hello',
    }));

    assert.strictEqual(logged.includes(PRIVATE_KEY), false, `data.apiKey leaked into the request line: ${logged}`);
    assert.strictEqual(logged.includes(SESSION_JWT), false, `data.authenticationToken leaked into the request line: ${logged}`);
    assert.strictEqual(logged.includes('hello'), true, `a non-credential field was dropped: ${logged}`);
  });

  test('every-credential-family-is-redacted-at-any-depth', async () => {
    // The request side runs the same family test the response side does:
    // a credential nested under any key is a credential, not just the two
    // exact top-level names.
    const data = { user: { password: 'x', apiKey: 'y', refresh_token: 'z' } };
    const redacted = redactDataForLog(data);
    const logged = serialize(redacted);

    for (const [key, raw] of Object.entries(data.user)) {
      assert.notStrictEqual(redacted.user[key], raw, `data.user.${key} reached the request line raw: ${logged}`);
      assert.match(String(redacted.user[key]), /^\*\*\*/, `data.user.${key} is rendered as redacted: ${logged}`);
    }
  });

  test('a-redacted-channel-still-reports-presence-and-last-4', async () => {
    // Same shape the authenticator's own lines use: enough to tell "a key
    // was sent" and to match it against a known key, never the key itself.
    const headers = redactHeadersForLog({ authorization: `Bearer ${PRIVATE_KEY}` });
    const data = redactDataForLog({ apiKey: PRIVATE_KEY });

    assert.strictEqual(headers.authorization, 'Bearer ***alue (29 chars)', serialize(headers));
    assert.strictEqual(data.apiKey, '***alue (29 chars)', serialize(data));
  });

  test('redaction-never-mutates-the-request', async () => {
    // ctx.request.headers IS req.headers and ctx.request.data is what the
    // route handler reads next, so a redaction that wrote through would
    // break authentication itself.
    const headers = { authorization: `Bearer ${PRIVATE_KEY}` };
    const data = { apiKey: PRIVATE_KEY, nested: { keep: true } };

    const redactedData = redactDataForLog(data);

    redactHeadersForLog(headers);

    assert.strictEqual(headers.authorization, `Bearer ${PRIVATE_KEY}`, 'the headers object was mutated');
    assert.strictEqual(data.apiKey, PRIVATE_KEY, 'the request data was mutated');
    assert.strictEqual(redactedData.nested, data.nested, 'untouched branches are carried by reference');
  });

  test('a-request-without-credentials-passes-through-unchanged', async () => {
    // The common case must stay fully readable: the line is the primary
    // request trace.
    const headers = { 'content-type': 'application/json', 'user-agent': 'omega-test' };
    const data = { name: 'set-a', count: 3 };

    assert.deepStrictEqual(redactHeadersForLog(headers), headers);
    assert.deepStrictEqual(redactDataForLog(data), data);
    assert.deepStrictEqual(redactHeadersForLog(undefined), {});
    assert.deepStrictEqual(redactDataForLog(undefined), {});
  });
});

describe('The request lines name nobody', () => {
  // A proxy adds the whole address of the request to its headers, where an @ is
  // `%40`, and `%2540` inside an address that is itself a parameter
  const ADDRESSES = {
    'as it was typed': '/omega/admin/users?search=ann.lee@site.test',
    'percent-encoded': '/omega/admin/users?search=ann.lee%40site.test',
    'in an address inside another': '/omega/portal?next=https%3A%2F%2Fsite.test%2F%3Femail%3Dann.lee%2540site.test',
    'by the name and the phone number': '/omega/portal?first_name=ann.lee&phone=site.test&page=2',
  };

  for (const [how, address] of Object.entries(ADDRESSES)) {
    test(`a person in a header's web address, ${how}`, () => {
      const headers = redactHeadersForLog({ 'x-original-url': address, host: 'api.example.com' });

      assertNoneHolds([serialize(headers)], ['ann.lee', 'site.test']);
      assert.strictEqual(headers.host, 'api.example.com', 'any other header stays');
    });
  }

  test('a long text is cut, and an address that stands across the cut is hidden whole', () => {
    // The address begins at the 95th character and ends past the 100th, the last one shown
    const start = `${'x'.repeat(93)} `;
    const text = `${start}quentin.featherstone@example.com and ${'more '.repeat(100)}`;

    assert.deepStrictEqual(redactDataForLog({ message: text, short: 'hello' }), {
      message: `${start}***... [truncated ${text.length - 100} chars]`,
      short: 'hello',
    });
  });
});

describe('A route whose body is somebody else\'s words', () => {
  // The service names its payer in keys of its own
  const EVENT = { id: 'evt_7', type: 'order.paid', note: 'for Quentin', payer: { full_name: 'Featherstone' } };
  const HANDLER = 'export default async ({ ctx }) => ctx.respond({ received: true });\n';

  /** One EVENT sent to a brand's own route `shop/post.js`: the answer's status, every line, and the two that show what was sent. */
  async function sendEvent(t, { route, path = '/shop', headers }) {
    const routesDir = writeTree({ 'shop/post.js': route }, 'omega-request-log-');
    const schemasDir = writeTree({ 'shop/post.js': 'export default () => ({ note: { type: \'string\' } });\n' }, 'omega-request-log-');
    const omega = bootOmega();
    const written = recordLines(t);

    const { status } = await serveOnce(
      (req, res) => pipeline.run(omega, path.slice(1), req, res, { routesDir, schemasDir, authenticate: false }),
      { path: `${path}?source=till`, method: 'POST', body: EVENT, headers },
    );
    const { lines } = written();
    const shown = (part) => JSON.parse(lines.find((line) => line.includes(part))?.match(/\{.*\}$/)?.[0] || 'null');

    return { status, lines, request: shown('Middleware.process(): Request'), settings: shown('Resolved settings') };
  }

  test('one that says so prints its field names, and the event\'s id and type', async (t) => {
    const { status, lines, request, settings } = await sendEvent(t, { route: `export const privateBody = true;\n${HANDLER}` });

    assert.strictEqual(status, 200);
    assert.deepStrictEqual(request, { source: 'till', body: { fields: 'id, type, note, payer', id: 'evt_7', type: 'order.paid' } });
    assert.deepStrictEqual(settings, { fields: 'note' });
    assertNoneHolds(lines, ['quentin', 'featherstone']);
  });

  test('one that says nothing prints what it was sent', async (t) => {
    const { status, request, settings } = await sendEvent(t, { route: HANDLER });

    assert.strictEqual(status, 200);
    assert.deepStrictEqual(request, { ...EVENT, source: 'till' });
    assert.deepStrictEqual(settings, { note: 'for Quentin' });
  });

  test('the request\'s line says the address and who named it', async (t) => {
    const { lines } = await sendEvent(t, { route: HANDLER, headers: { 'x-forwarded-for': '203.0.113.7', 'x-country-code': 'DE' } });

    assertRequestLineHolds(lines, ['Request (203.0.113.7 by google @ DE, ']);
  });

  // A service pointed at a path nobody serves sends its payers there too
  test('a route that does not exist prints the field names alone', async (t) => {
    const { status, lines, request } = await sendEvent(t, { route: HANDLER, path: '/shops' });

    assert.strictEqual(status, 404);
    assert.strictEqual(request.body.fields, 'id, type, note, payer');
    assertNoneHolds(lines, ['quentin', 'featherstone']);
  });

  const BODIES = {
    'an event inside its delivery (Coinbase)': {
      body: { id: 'delivery-1', event: { id: 'evt_7', type: 'charge:confirmed', data: { name: 'Quentin' } } },
      printed: { fields: 'id, event', id: 'evt_7', type: 'charge:confirmed' },
    },
    'a list of events (SendGrid)': {
      body: [{ email: 'q@example.com', event: 'open', sg_event_id: 'sg-1' }, { event: 'click', sg_event_id: 'sg-2', reason: 'Quentin' }],
      printed: { fields: 'email, event, sg_event_id, reason', id: 'sg-1, sg-2', type: 'open, click' },
    },
    'bytes nobody could parse': { body: Buffer.from('Quentin'), printed: { fields: '(none)' } },
  };

  for (const [what, { body, printed }] of Object.entries(BODIES)) {
    test(`${what} prints as its field names, id and type`, () => {
      assert.deepStrictEqual(JSON.parse(serialize(describeBodyForLog(body))), printed);
    });
  }
});
