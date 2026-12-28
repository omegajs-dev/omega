/**
 * Test: looking an address up at the two mailing services, findContact() of each and Marketing.find()
 *
 * A service that did not answer is never a person who is not on its list: an admin would be told
 * so, and a removal would say it is done. SendGrid and Beehiiv are clouds, so their servers are
 * stood in for, on a development backend, since a plain test run asks neither.
 */
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/backend/test');
const Marketing = require('../../../dist/omega/libraries/email/marketing/index.js');
const { providerModule } = require('../../../dist/omega/libraries/email/providers/index.js');
const { mailingServices, ownBackend } = require('../../lib/_request-lines.js');
const { ownContext } = require('../../lib/_own-omega.js');

// Both mailing roles on
applyEnv({ SENDGRID_API_KEY: 'sendgrid-key', BEEHIIV_API_KEY: 'beehiiv-key' });

const CONFIG = {
  marketing: {
    campaigns: { enabled: true, providers: { sendgrid: { listId: 'list_1' } } },
    newsletter: { enabled: true, providers: { beehiiv: { publicationId: 'pub_1' } } },
  },
};

const EMAIL = 'quentin.featherstone@omegajs-test.dev';

/** Each service: its role, its host, how it holds the address, and the start of the one path that looks it up. */
const SERVICES = {
  sendgrid: {
    role: 'campaigns',
    host: 'api.sendgrid.com',
    holding: () => ({ job_id: 'job_1', result: { [EMAIL]: { contact: { id: 'contact_1', email: EMAIL, list_ids: ['list_1'] } } } }),
    lookUp: '/v3/marketing/contacts/search/emails',
  },
  beehiiv: {
    role: 'newsletter',
    host: 'api.beehiiv.com',
    holding: () => ({ data: { id: 'sub_1', email: EMAIL, status: 'active' } }),
    lookUp: '/v2/publications/pub_1/subscriptions/by_email/',
  },
};

const refusing = (status) => () => new Response(JSON.stringify({ errors: [{ message: `It said ${status}` }] }), { status });

/** The two ways a service fails to say whether it has the address. */
const FAILURES = {
  'a refusal': refusing(500),
  'no answer at all': () => { throw new TypeError('fetch failed'); },
};

/**
 * The library on a backend whose services both hold the address, but for the answers a case gives.
 * @param {object} t - The case
 * @param {Object<string, function(): object>} [answers] - What a service answers instead, by its id
 * @param {string} [environment] - The backend's own
 * @returns {Promise<{ ctx: object, marketing: object, asked: Object<string, string[]> }>} `asked` is the path of each request, by service
 */
async function libraryOn(t, answers = {}, environment = 'development') {
  const asked = { sendgrid: [], beehiiv: [] };

  mailingServices(t, Object.fromEntries(Object.entries(SERVICES).map(([id, { host, holding }]) => [host, (body, path) => {
    asked[id].push(path);

    return (answers[id] || holding)();
  }])));

  const { omega } = await ownBackend(t, { config: CONFIG, env: { OMEGA_ENVIRONMENT: environment } });
  const { ctx } = ownContext(omega);

  return { ctx, marketing: new Marketing(ctx), asked };
}

describe('Looking an address up at a mailing service', () => {
  for (const [id, { role, lookUp }] of Object.entries(SERVICES)) {
    const other = Object.keys(SERVICES).find((name) => name !== id);

    test(`${id}: an address it does not have is null`, async (t) => {
      const { ctx } = await libraryOn(t, { [id]: refusing(404) });

      assert.strictEqual(await providerModule(id).findContact(EMAIL, { ctx }), null);
    });

    for (const [what, answer] of Object.entries(FAILURES)) {
      test(`${id}: ${what} is thrown, by the look-up and by find(), though the other service answers`, async (t) => {
        const { ctx, marketing } = await libraryOn(t, { [id]: answer });

        await assert.rejects(providerModule(id).findContact(EMAIL, { ctx }));
        await assert.rejects(marketing.find(EMAIL, {}));
      });
    }

    test(`${id}: a removal whose look-up failed says so and deletes nothing there, and the other service is done`, async (t) => {
      const { marketing, asked } = await libraryOn(t, { [id]: refusing(500) });
      const results = await marketing.remove(EMAIL);

      assert.strictEqual(results[role].success, false, JSON.stringify(results));
      assert.deepStrictEqual(asked[id].filter((path) => !path.startsWith(lookUp)), [], 'it is asked where the address is, and no more');
      assert.strictEqual(results[SERVICES[other].role].success, true, JSON.stringify(results));
    });
  }

  test('a plain test run asks neither service', async (t) => {
    const { marketing, asked } = await libraryOn(t, {}, 'testing');
    await marketing.find(EMAIL, {});

    assert.deepStrictEqual(asked, { sendgrid: [], beehiiv: [] });
  });
});
