/**
 * The email provider rows meet the backend: each row has its provider file,
 * the file carries the operations the row lists, a provider's field view comes
 * from its row, and a role is reached, and gated, through its row.
 *
 * The real provider modules, catalog and Marketing library, and the emulator for
 * the one user add() looks up. The role gate swaps the provider calls in place;
 * the role send runs against the fake provider API in _campaign-harness.js.
 */
const path = require('node:path');
const jetpack = require('fs-jetpack');
const assert = require('node:assert/strict');
const { describe, test, applyEnv, ownEnv } = require('@omega.js/backend/test');
const { EMAIL_PROVIDERS } = require('../../dist/vendor/config/index.js');
const { FIELDS, fieldsForProvider } = require('../../dist/omega/libraries/email/constants.js');
const Marketing = require('../../dist/omega/libraries/email/marketing/index.js');
const Context = require('../../dist/omega/context.js');
const { brandConfig, fakeProviderApi, PROVIDER_KEYS, withProviderApi, campaignCtx } = require('../lib/_campaign-harness.js');
const { ownFirestore } = require('../lib/_own-firestore.js');
const { ownOmega } = require('../lib/_own-omega.js');

const PROVIDERS_DIR = path.join(__dirname, '..', '..', 'dist', 'omega', 'libraries', 'email', 'providers');
const ROWS = Object.values(EMAIL_PROVIDERS);
const EMAIL = 'row.reader@omegajs-test.dev';

const providerFile = (id) => require(path.join(PROVIDERS_DIR, `${id}.js`));

applyEnv(PROVIDER_KEYS);

// A marketing block with every row's role on and its provider picked
const PICKED = Object.fromEntries(ROWS.map((row) => [row.role, { enabled: true, providers: { [row.id]: {} } }]));

/** Swap every row's contact calls for recorders; answers who was asked, and what the run answered. */
async function withContactRecorders(run) {
  const asked = [];
  const contactCalls = (row) => ({
    // The provider's own fields are read off its account
    buildFields: async () => ({}),
    addContact: async () => { asked.push(row.id); return { success: true }; },
    removeContact: async () => { asked.push(row.id); return { success: true }; },
  });
  const originals = ROWS.map((row) => [row.id, Object.fromEntries(Object.keys(contactCalls(row)).map((name) => [name, providerFile(row.id)[name]]))]);

  ROWS.forEach((row) => Object.assign(providerFile(row.id), contactCalls(row)));

  try {
    return { result: await run(), asked };
  } finally {
    originals.forEach(([id, calls]) => Object.assign(providerFile(id), calls));
  }
}

/**
 * A context on an instance of the case's own, over its `admin` when the call reads a user, on
 * the extended lane: the one where a testing run reaches the providers.
 */
function ctxOn(marketing, admin) {
  return new Context(ownOmega({ admin, config: { marketing }, env: { TEST_EXTENDED_MODE: '1' } }));
}

describe('Email provider rows: files, operations, field views and the role gate', () => {
  test('every provider file has a row and every row has a file', () => {
    const files = jetpack.list(PROVIDERS_DIR).filter((name) => name.endsWith('.js') && name !== 'index.js').map((name) => name.replace(/\.js$/, '')).sort();

    assert.deepStrictEqual(ROWS.map((row) => row.id).sort(), files, 'the rows and the provider files name the same providers');
  });

  test('the provider index answers every row\'s file by its id, and holds no entry without a row', () => {
    const { PROVIDER_MODULES, providerModule } = require(path.join(PROVIDERS_DIR, 'index.js'));

    assert.deepStrictEqual(Object.keys(PROVIDER_MODULES).sort(), ROWS.map((row) => row.id).sort(), 'the index and the rows name the same providers');

    for (const row of ROWS) {
      assert.strictEqual(providerModule(row.id) === providerFile(row.id), true, `the index answers ${row.id} with its own file`);
    }
  });

  test('each provider file exports every operation its row lists, as a function', () => {
    for (const row of ROWS) {
      const provider = providerFile(row.id);
      const missing = row.operations.filter((name) => typeof provider[name] !== 'function');

      assert.deepStrictEqual(missing, [], `${row.id}.js is missing operations its row lists`);
    }
  });

  test('a provider\'s field view is the catalog less the fields its row stores natively', () => {
    for (const row of ROWS) {
      const view = fieldsForProvider(row.id);
      const expected = Object.keys(FIELDS).filter((name) => !row.nativeFields.includes(name));

      assert.deepStrictEqual([...view].sort(), expected.sort(), `${row.id}'s view follows its row`);
    }
  });

  test('a role whose row\'s env key is unset is off, and the other role stays on', () => {
    for (const row of ROWS) {
      const env = ownEnv({ [row.envKey]: undefined });
      const on = ROWS.filter((other) => Marketing.roleOn({ marketing: PICKED }, other.role, { env })).map((other) => other.id);

      assert.deepStrictEqual(on, ROWS.filter((other) => other.id !== row.id).map((other) => other.id), `with ${row.envKey} unset every role but ${row.role} is on`);
    }
  });

  test('rolesOff says why every role asked for is off, and answers null while one is on or none is asked for', () => {
    const marketing = { ...PICKED, campaigns: { ...PICKED.campaigns, enabled: false } };
    const env = ownEnv({ BEEHIIV_API_KEY: undefined });
    const off = (roles, options) => Marketing.rolesOff({ marketing }, roles, { env, ...options });
    const both = 'the campaigns role is off (marketing.campaigns.enabled: false) and the newsletter role is off (no BEEHIIV_API_KEY)';

    assert.strictEqual(off(['newsletter']), 'the newsletter role is off (no BEEHIIV_API_KEY)');
    assert.strictEqual(off(['campaigns', 'newsletter']), both);
    assert.strictEqual(off(undefined), 'the campaigns role is off (marketing.campaigns.enabled: false)', 'no roles means SendGrid\'s alone');

    // The config alone has the newsletter on
    assert.strictEqual(off(['newsletter'], { keys: false }), null);
    assert.strictEqual(off(['campaigns', 'newsletter'], { keys: false }), null);
    assert.strictEqual(Marketing.roleOff({ marketing }, 'newsletter', { env, keys: false }), null);

    assert.strictEqual(off([]), null, 'the send answers an empty list');
    assert.strictEqual(off(['sendgrid']), null, 'and a word that is no role');
  });

  test('a role that is off is never reached, and the other role still runs', async () => {
    for (const row of ROWS) {
      const ctx = ctxOn({ ...PICKED, [row.role]: { ...PICKED[row.role], enabled: false } });
      const { asked } = await withContactRecorders(() => ctx.email.remove(EMAIL));

      assert.deepStrictEqual(asked, ROWS.filter((other) => other.id !== row.id).map((other) => other.id), `with the ${row.role} role off only the other rows are asked`);
    }
  });

  test('with beehiiv off a contact is added, synced and removed at SendGrid alone', async () => {
    const { admin } = await ownFirestore();
    const ctx = ctxOn({ ...PICKED, newsletter: { enabled: true, providers: { beehiiv: false } } }, admin);

    for (const [name, call] of Object.entries({
      add: () => ctx.email.add({ email: EMAIL, firstName: 'Row', lastName: 'Reader' }),
      sync: () => ctx.email.sync({ auth: { uid: 'uid-row-reader', email: EMAIL } }),
      remove: () => ctx.email.remove(EMAIL),
    })) {
      const { result, asked } = await withContactRecorders(call);

      assert.deepStrictEqual(asked, ['sendgrid'], name);
      assert.strictEqual(result.campaigns?.success, true, `${name} answers ${JSON.stringify(result)}`);
      assert.strictEqual('newsletter' in result, false, `${name} answers ${JSON.stringify(result)}`);
    }
  });

  test('a campaign saved for the newsletter role is sent through that role alone', async () => {
    const api = fakeProviderApi();

    const result = await withProviderApi(api, () => campaignCtx().ctx.email.sendCampaign({
      name: '[TEST] Calendar newsletter',
      subject: 'Calendar newsletter',
      template: 'card',
      data: { content: { title: 'Calendar', message: 'Saved from the admin calendar.' } },
      providers: ['newsletter'],
      sendAt: 'now',
    }));

    assert.strictEqual(result?.newsletter?.success, true, `the newsletter role sends, got ${JSON.stringify(result)}`);
    assert.strictEqual(api.beehiivPosts().length, 1, 'one post goes out through the newsletter role');
    assert.strictEqual(api.singleSends().length, 0, 'the campaigns role is not reached');
  });

  test('a campaign for both roles sent with both off answers each role\'s own reason, with no code that would end it for good', async () => {
    const api = fakeProviderApi();
    const config = brandConfig();

    config.marketing.campaigns.enabled = false;
    config.marketing.newsletter.providers.beehiiv = false;

    const result = await withProviderApi(api, () => campaignCtx({ config }).ctx.email.sendCampaign({
      name: '[TEST] Every role off',
      subject: 'Every role off',
      template: 'card',
      data: { content: { title: 'Off', message: 'Never sent.' } },
      providers: ['campaigns', 'newsletter'],
      sendAt: 'now',
    }));

    assert.deepStrictEqual(result, {
      campaigns: { success: false, error: 'the campaigns role is off (marketing.campaigns.enabled: false)' },
      newsletter: { success: false, error: 'the newsletter role is off (marketing.newsletter.providers.beehiiv: false)' },
    });
    assert.deepStrictEqual(api.calls, [], 'no service is asked');
  });
});
