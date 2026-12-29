/**
 * Test: a deployed backend that holds the brand's edge key answers a request only when the
 * request brings that key. Every other one ends at once with the right address: its route is
 * not loaded, and nobody is looked up.
 *
 * Each is a real request to a local server, with the headers as Google, Hosting and Cloudflare
 * write them, to an instance of the case's own that says it is deployed.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, test, ownEnv, writeTree } = require('@omega.js/backend/test');
const { dispatch } = require('../../../dist/omega/router.js');
const { bootOmega } = require('../../lib/_boot-omega.js');
const { serveOnce } = require('../../lib/_handler-cases.js');
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { recordLines, assertNoneHolds } = require('../../lib/_request-lines.js');

const KEY = 'made-up-edge-key';
const ADMIN_KEY = 'made-up-admin-key';
const BRAND = { id: 'acme', name: 'Acme', url: 'https://acme.com' };
// A live project, since a demo one has no edge key
const LIVE = { provider: 'firebase', config: { projectId: 'acme-live' } };

const VISITOR = '203.0.113.7';
// A machine of Google's, which Hosting passes a request on through, and one of Cloudflare's own addresses
const GOOGLE = '142.250.32.168';
const CLOUDFLARE = '162.158.1.1';

// The two ways to go around Cloudflare
const WAYS = {
  'that-the-hosting-site-handed-on': { 'x-forwarded-for': `${VISITOR}, ${GOOGLE}` },
  'straight-from-its-caller': { 'x-forwarded-for': VISITOR },
};
const HANDED_ON = WAYS['that-the-hosting-site-handed-on'];

const ADA = { auth: { uid: 'ada', email: 'ada@example.com' }, api: { clientId: 'client-of-ada', privateKey: 'key-of-ada' } };
const AS_ADA = { authorization: `Bearer ${ADA.api.privateKey}` };

const FILES = {
  // Leaves a file beside itself once it is loaded, and answers who called
  'routes/shown/get.js': `import fs from 'node:fs';

fs.writeFileSync(new URL('loaded', import.meta.url), '');

export default async ({ ctx, user }) => ctx.respond({ uid: user.auth.uid });
`,
  'schemas/shown/get.js': 'export default () => ({});\n',
  // An assistant's tool that answers whose address the call came from, and who named it
  'mcp.js': `export default [{
  name: 'where_from',
  description: 'Where the call came from',
  role: 'user',
  inputSchema: { type: 'object', properties: {} },
  handler: async ({ ctx }) => [ctx.request.geolocation.ip, ctx.request.addressFrom].join(' by '),
}];
`,
};

// What a request of Ada's ends with, and what the backend did for it
const REFUSED = { status: 403, said: 'Not at this address: call https://api.acme.com', loaded: false, lookedUp: false };
const SERVED = { status: 200, said: '{"uid":"ada"}', loaded: true, lookedUp: true };

/** An answer's own words: the tag of the request stands behind an error's, in brackets. */
const wordsOf = (text) => text.split(' (')[0];

/**
 * A deployed backend of the brand on acme.com that holds a key and knows Ada, with a route of the brand's own.
 * @param {object} t - The case
 * @param {object} [options]
 * @param {Object<string, string|undefined>} [options.env] - Vars set on its own env; `undefined` removes one
 * @param {object} [options.config] - Top-level config keys, each replacing the whole
 * @param {string} [options.projectType] - `custom` for a server of the brand's own
 * @returns {Promise<{ omega: object, ask: Function }>} `ask(headers, handle)`: one request of Ada's to the
 *   brand's route, or to `handle`: its `text`, `allowed`, the website a browser may show it to, and `did`,
 *   as REFUSED and SERVED are
 */
async function backend(t, { env, config, projectType } = {}) {
  const { admin } = await ownFirestore({ docs: { 'users/ada': ADA } });
  const omega = bootOmega(undefined, {
    projectType,
    env: ownEnv({ OMEGA_ENVIRONMENT: 'production', GCLOUD_PROJECT: undefined, OMEGA_EDGE_KEY: KEY, OMEGA_ADMIN_KEY: ADMIN_KEY, ...env }),
  });
  Object.assign(omega.config, { brand: BRAND, cloud: LIVE, ...config });
  omega.firebase.admin = admin;
  omega.cwd = writeTree(FILES, 'omega-raw-address-');
  const lookups = t.mock.method(admin.firestore(), 'collection');

  return {
    omega,
    async ask(headers, handle = (req, res) => omega.routes.run('shown', { req, res })) {
      let response;
      const { status, text } = await serveOnce((req, res) => {
        response = res;
        return handle(req, res);
      }, { path: '/shown', headers: { ...AS_ADA, ...headers } });

      return {
        text,
        allowed: response.getHeader('access-control-allow-origin'),
        did: {
          status,
          said: wordsOf(text),
          loaded: fs.existsSync(path.join(omega.cwd, 'routes', 'shown', 'loaded')),
          lookedUp: lookups.mock.calls.some(({ arguments: [name] }) => name === 'users'),
        },
      };
    },
  };
}

describe('a request without the brand\'s key', () => {
  for (const [way, headers] of Object.entries(WAYS)) {
    test(`one-${way}-is-told-the-right-address-its-route-not-loaded-and-nobody-looked-up`, async (t) => {
      const { ask } = await backend(t);

      assert.deepStrictEqual((await ask(headers)).did, REFUSED);
    });
  }

  test('one-with-another-key-is-refused-the-same-and-no-key-is-in-the-answer-or-on-a-line', async (t) => {
    const { ask } = await backend(t, { env: { OMEGA_DEBUG: 'true' } });
    const written = recordLines(t);

    const { did, text } = await ask({ ...HANDED_ON, 'omega-edge-key': 'another-made-up-key' });

    assert.deepStrictEqual(did, REFUSED);
    const { lines, debug } = written();
    assertNoneHolds([text, ...lines, ...debug], ['another-made-up-key', KEY]);
  });

  test('two-from-cloudflare-are-refused-and-one-line-names-the-command-that-mends-the-rule', async (t) => {
    const { ask } = await backend(t);
    const written = recordLines(t);

    for (const visitor of [VISITOR, '203.0.113.8']) {
      assert.deepStrictEqual((await ask({ 'x-forwarded-for': `${CLOUDFLARE}, ${GOOGLE}`, 'cf-connecting-ip': visitor })).did, REFUSED);
    }

    const said = written().lines.filter((line) => line.includes('npx omega manage'));
    assert.strictEqual(said.length, 1, said.join('\n'));
  });

  test('one-of-a-page-on-another-website-is-refused-in-words-its-browser-may-read', async (t) => {
    const { ask } = await backend(t);

    const { did, allowed } = await ask({ ...HANDED_ON, origin: 'https://shop.example' });

    assert.deepStrictEqual(did, REFUSED);
    assert.strictEqual(allowed, 'https://shop.example');
  });

  test('one-to-a-function-of-the-brands-own-is-refused-unless-the-function-answers-at-any-address', async (t) => {
    const { omega, ask } = await backend(t);
    const functionWith = (options) => omega.firebase.functions.https.onRequest((req, res) => omega.routes.run('shown', { req, res }, options));

    assert.deepStrictEqual((await ask(HANDED_ON, functionWith())).did, REFUSED);
    assert.deepStrictEqual((await ask(HANDED_ON, functionWith({ anyAddress: true }))).did, SERVED);
  });
});

describe('a request the backend answers', () => {
  for (const [held, brought] of [[KEY, KEY], ['the-new-key,the-old-key', 'the-new-key'], ['the-new-key,the-old-key', 'the-old-key']]) {
    test(`one-with-${brought}-to-a-backend-that-holds-${held}-however-it-came`, async (t) => {
      const { ask } = await backend(t, { env: { OMEGA_EDGE_KEY: held } });

      for (const [way, headers] of Object.entries(WAYS)) {
        assert.deepStrictEqual((await ask({ ...headers, 'omega-edge-key': brought })).did, SERVED, way);
      }
    });
  }

  for (const [which, world] of Object.entries({
    'that-holds-no-key': { env: { OMEGA_EDGE_KEY: undefined } },
    'of-a-brand-on-github-io': { config: { brand: { ...BRAND, url: 'https://acme.github.io/acme-web' } } },
    'of-a-brand-whose-edge-service-is-off': { config: { edge: { providers: { cloudflare: { enabled: false } } } } },
    'in-development': { env: { OMEGA_ENVIRONMENT: 'development' } },
    'in-testing': { env: { OMEGA_ENVIRONMENT: 'testing' } },
    'on-a-server-of-the-brands-own': { projectType: 'custom' },
  })) {
    test(`one-without-the-key-to-a-backend-${which}`, async (t) => {
      const { ask } = await backend(t, world);

      assert.deepStrictEqual((await ask(HANDED_ON)).did, SERVED);
    });
  }
});

describe('omega\'s own function', () => {
  const CALL = {
    method: 'POST',
    headers: { ...AS_ADA, accept: 'application/json, text/event-stream' },
    body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'where_from', arguments: {} } },
  };
  const EXCHANGE = { method: 'POST', body: { code: ADMIN_KEY } };
  const REGISTER = { method: 'POST', body: {} };

  // A route, the assistant's endpoint, and each address of its sign-in, by what it answers with the key
  const ADDRESSES = {
    '/omega/health': { status: 200 },
    '/omega/mcp': { status: 200, request: CALL },
    '/.well-known/oauth-protected-resource': { status: 200 },
    '/.well-known/oauth-authorization-server': { status: 200 },
    '/omega/mcp/authorize': { status: 200 },
    '/omega/mcp/token': { status: 200, request: EXCHANGE },
    '/omega/mcp/register': { status: 201, request: REGISTER },
    '/authorize': { status: 200 },
    '/token': { status: 200, request: EXCHANGE },
    '/register': { status: 201, request: REGISTER },
  };

  /** What each address answers a request with these headers, by its path. */
  async function askEach(omega, headers) {
    const answers = {};
    for (const [address, { request }] of Object.entries(ADDRESSES)) {
      answers[address] = await serveOnce((req, res) => dispatch(omega, req, res), { path: address, ...request, headers: { ...request?.headers, ...headers } });
    }

    return answers;
  }

  /** One value for each address. */
  const forEach = (read) => Object.fromEntries(Object.keys(ADDRESSES).map((address) => [address, read(address)]));

  test('without-the-key-every-address-is-told-the-right-one', async (t) => {
    const { omega } = await backend(t);

    const answers = await askEach(omega, HANDED_ON);

    assert.deepStrictEqual(
      forEach((address) => ({ status: answers[address].status, said: wordsOf(answers[address].text) })),
      forEach(() => ({ status: REFUSED.status, said: REFUSED.said })),
    );
  });

  test('with-the-key-every-address-answers-and-an-assistants-tool-gets-the-visitor-the-zone-named', async (t) => {
    const { omega } = await backend(t);

    const answers = await askEach(omega, { 'x-forwarded-for': `${CLOUDFLARE}, ${GOOGLE}`, 'omega-edge-key': KEY, 'omega-visitor-ip': VISITOR });

    assert.deepStrictEqual(forEach((address) => answers[address].status), forEach((address) => ADDRESSES[address].status));
    assert.ok(answers['/omega/mcp'].text.includes(`${VISITOR} by edge`), answers['/omega/mcp'].text);
  });
});
