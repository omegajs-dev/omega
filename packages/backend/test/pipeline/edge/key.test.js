/**
 * Test: the brand's key is on no line and in no answer. The rule in the brand's Cloudflare
 * zone sets two headers, the key and the visitor's address; the Context reads both and takes
 * them off the request before a schema, a route or a line gets it.
 *
 * All but the last case are one whole request through the pipeline to an instance of its own,
 * whose debug lines are on.
 */
const assert = require('node:assert/strict');
const { describe, test, ownEnv, writeTree } = require('@omega.js/backend/test');
const pipeline = require('../../../dist/omega/pipeline.js');
// The copy the instance loads
const monitoring = require('../../../dist/vendor/monitoring/node.js');
const { bootOmega } = require('../../lib/_boot-omega.js');
const { serveOnce } = require('../../lib/_handler-cases.js');
const { recordLines, assertNoneHolds } = require('../../lib/_request-lines.js');

const KEY = 'made-up-edge-key';
const RULE_HEADERS = ['omega-edge-key', 'omega-visitor-ip'];

const FILES = {
  // Answers every form the headers of a request have
  'routes/shown/post.js': `export default async ({ ctx, data }) => ctx.respond({
    parsed: ctx.request.headers, req: ctx.req.headers, raw: ctx.req.rawHeaders, schema: data.seen,
  });
`,
  'schemas/shown/post.js': 'export default ({ headers }) => ({ seen: { type: \'string\', default: JSON.stringify(headers) } });\n',
  'routes/broken/post.js': `export default async ({ ctx }) => {
  ctx.debug('what came in', ctx.request.headers, ctx.req.rawHeaders);
  throw new Error('no route for ' + JSON.stringify(ctx.req.headers));
};
`,
  'schemas/broken/post.js': 'export default () => ({});\n',
};

/** One request to the route `name`, bringing `key`: its status, its answer, and every line written, the debug ones apart. */
async function ask(t, name, key) {
  // An error's line names this folder, so its name holds none of the words that are looked for
  const dir = writeTree(FILES, 'omega-private-header-');
  const omega = bootOmega(undefined, { env: ownEnv({ OMEGA_EDGE_KEY: KEY, OMEGA_DEBUG: 'true' }) });
  const written = recordLines(t);

  const answer = await serveOnce(
    (req, res) => pipeline.run(omega, name, req, res, { routesDir: `${dir}/routes`, schemasDir: `${dir}/schemas`, authenticate: false }),
    {
      path: `/${name}`,
      method: 'POST',
      body: {},
      headers: { 'x-forwarded-for': '162.158.1.1', 'x-fixture': 'kept', 'omega-edge-key': key, 'omega-visitor-ip': '203.0.113.7' },
    },
  );

  return { ...answer, ...written() };
}

describe('the brand\'s key is on no line and in no answer', () => {
  for (const [which, key] of Object.entries({ 'the key of the brand': KEY, 'any other': 'another-made-up-key' })) {
    test(`a route and a schema that show their headers, on a request with ${which}`, async (t) => {
      const { status, text, lines, debug } = await ask(t, 'shown', key);

      assert.strictEqual(status, 200, text);
      const { parsed, req, raw, schema } = JSON.parse(text);
      for (const seen of [parsed, req, JSON.parse(schema)]) assert.strictEqual(seen['x-fixture'], 'kept', text);
      assert.ok(raw.includes('x-fixture'), text);
      assertNoneHolds([text, ...lines, ...debug], [key, ...RULE_HEADERS]);
    });

    test(`a route that throws, on a request with ${which}`, async (t) => {
      const { status, text, lines, debug } = await ask(t, 'broken', key);

      assert.strictEqual(status, 500, text);
      assert.ok(debug.some((line) => line.includes('what came in')), 'the debug lines are on');
      assertNoneHolds([text, ...lines, ...debug], [key, ...RULE_HEADERS]);
    });
  }

  // Sentry is a cloud, so its entry is stood in for: what it does with the names is monitoring's own suite
  test('the error reports are handed the name of every header that holds a credential, and both of the rule', (t) => {
    const { mock } = t.mock.method(monitoring, 'initialize', () => null);

    bootOmega(undefined, { sentry: true });

    const [{ privateHeaders = [] }] = mock.calls[0].arguments;
    const owed = ['authorization', 'omega-admin-key', 'cookie', ...RULE_HEADERS];
    assert.deepStrictEqual(owed.filter((name) => !privateHeaders.includes(name)), []);
  });
});
