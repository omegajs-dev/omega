/**
 * Test: how OpenAI is told who a request is for (libraries/ai/providers/openai.js)
 *
 * OpenAI stops one abuser by a code that names nobody: the account's id for a person who
 * is signed in, a keyed hash of the address for a visitor, and none for work nobody asked
 * for. The address itself never leaves the backend. Each case runs the real call.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { SYSTEM_PROMPT_INJECTIONS } = require('../../dist/omega/libraries/ai/index.js')._internals;
const { ownOmega, ownContext } = require('../lib/_own-omega.js');
const { CLAUDE_PROVIDERS, modelServer } = require('../lib/_model-server.js');

const VISITOR = '203.0.113.7';
const OTHER_VISITOR = '198.51.100.23';
const MESSAGES = [{ role: 'user', content: 'Where is order 42?' }];

/** The two fields that can say who asked, `user` being the one OpenAI replaced. */
const WHO_FIELDS = ['safety_identifier', 'user'];
const whoIn = (body) => Object.fromEntries(Object.entries(body).filter(([name]) => WHO_FIELDS.includes(name)));

/**
 * The ctx of one asker, on an instance of its own: the person `uid` names, the visitor at
 * `address`, or with neither a job nobody asked for. `adminKey: null` is a backend without one.
 */
function asker({ uid, address, adminKey = 'admin-key-of-the-case' } = {}) {
  const omega = ownOmega({ env: { OMEGA_ADMIN_KEY: adminKey } });
  // The boot fills in each required key it misses, so this one is taken off after it
  if (!adminKey) delete omega.options.env.OMEGA_ADMIN_KEY;

  const exchange = address && { req: { method: 'POST', headers: { 'x-forwarded-for': address }, query: {}, body: {} } };

  return ownContext(omega, exchange, { user: uid && { auth: { uid } } }).ctx;
}

/**
 * One text for each asker, in order.
 * @returns {Promise<{ bodies: object[], moderations: object[], sent: string }>} The bodies of the
 *   requests and of the checks made ahead of them, and `sent`, everything that went out, as text
 */
async function askFor(t, askers, options) {
  const checks = [];
  const requests = modelServer(t, askers.map(() => 'It has shipped.'), { moderations: checks });

  for (const ctx of askers) await ctx.ai.request({ messages: MESSAGES, ...options });

  return {
    bodies: requests.map(({ body }) => body),
    moderations: checks.map(({ body }) => body),
    sent: JSON.stringify([requests, checks]),
  };
}

describe('Who a text is for, as OpenAI is told', () => {
  test('a signed-in person is the id of their account', async (t) => {
    const { bodies } = await askFor(t, [asker({ uid: 'account-of-the-caller', address: VISITOR })]);

    assert.deepStrictEqual(whoIn(bodies[0]), { safety_identifier: 'account-of-the-caller' });
  });

  test('an account the call names comes ahead of the caller\'s own', async (t) => {
    const { bodies } = await askFor(t, [asker({ uid: 'account-of-the-caller' })], { user: { auth: { uid: 'account-it-is-for' } } });

    assert.deepStrictEqual(whoIn(bodies[0]), { safety_identifier: 'account-it-is-for' });
  });

  test('a visitor is one code for one address, made with the backend\'s key, and the address is sent nowhere', async (t) => {
    const { bodies, sent } = await askFor(t, [
      asker({ address: VISITOR }),
      asker({ address: VISITOR }),
      asker({ address: OTHER_VISITOR }),
      asker({ address: VISITOR, adminKey: 'admin-key-of-another-brand' }),
    ]);
    const [first, again, other, elsewhere] = bodies.map((body) => body.safety_identifier);

    assert.match(`${first}`, /^[0-9a-f]{64}$/);
    assert.strictEqual(again, first);
    assert.notStrictEqual(other, first);
    // A hash without the key is one anybody can make of every address there is
    assert.notStrictEqual(elsewhere, first);
    for (const address of [VISITOR, OTHER_VISITOR]) assert.ok(!sent.includes(address), `${address} went out: ${sent}`);
  });

  test('two addresses of one home network are one code, and another network has its own', async (t) => {
    const addresses = ['2001:db8:1:2::1', '2001:db8:1:2:aaaa:bbbb:cccc:dddd', '2001:db8:1:3::1'];
    const { bodies } = await askFor(t, addresses.map((address) => asker({ address })));
    const [phone, laptop, neighbor] = bodies.map((body) => body.safety_identifier);

    assert.strictEqual(laptop, phone);
    assert.notStrictEqual(neighbor, phone);
  });

  test('a visitor of a backend with no admin key is nobody, never the address', async (t) => {
    const { bodies, sent } = await askFor(t, [asker({ address: VISITOR, adminKey: null })]);

    assert.deepStrictEqual(whoIn(bodies[0]), {});
    assert.ok(!sent.includes(VISITOR), `the address went out: ${sent}`);
  });

  test('work nobody asked for is nobody', async (t) => {
    const { bodies } = await askFor(t, [asker()]);

    assert.deepStrictEqual(whoIn(bodies[0]), {});
  });

  test('the check of a text ahead of it holds the model and the text alone', async (t) => {
    const { moderations } = await askFor(t, [asker({ uid: 'account-of-the-caller' })]);

    assert.deepStrictEqual(moderations.map((body) => Object.keys(body).sort()), [['input', 'model']]);
  });
});

describe('Who a picture is for, as OpenAI is told', () => {
  test('the caller\'s account, or the one the call names', async (t) => {
    const requests = modelServer(t, ['a picture', 'another picture']);
    const { ai } = asker({ uid: 'account-of-the-caller' });

    await ai.image({ prompt: 'A box.' });
    await ai.image({ prompt: 'A box.', user: { auth: { uid: 'account-it-is-for' } } });

    assert.deepStrictEqual(requests.map(({ body }) => whoIn(body)), [
      { safety_identifier: 'account-of-the-caller' },
      { safety_identifier: 'account-it-is-for' },
    ]);
  });
});

describe('Who a text is for, on the Claude providers', () => {
  for (const provider of CLAUDE_PROVIDERS) {
    test(`${provider} is sent the same request whoever asks`, async (t) => {
      const askers = [asker({ uid: 'account-of-the-caller' }), asker({ address: VISITOR }), asker()];
      const { bodies } = await askFor(t, askers, { provider, model: 'claude-haiku-4-5', maxTokens: 100, temperature: 0.2 });
      const request = { model: 'claude-haiku-4-5', max_tokens: 100, temperature: 0.2, system: SYSTEM_PROMPT_INJECTIONS.join('\n'), messages: MESSAGES };

      assert.deepStrictEqual(bodies, [request, request, request]);
    });
  }
});
