/**
 * The email provider rows meet the backend: each row has its provider file,
 * the file carries the operations the row lists, a provider's field view comes
 * from its row, and a role is reached, and gated, through its row.
 *
 * Plain-node: the real provider modules, catalog and Marketing library. The
 * role gate swaps the provider calls in place (the remove-log-privacy idiom);
 * the role send runs against the fake provider API in _campaign-harness.js.
 */
const path = require('node:path');
const jetpack = require('fs-jetpack');
const assert = require('node:assert/strict');
const { describe, test, withEnv } = require('@omega.js/backend/test');
const { EMAIL_PROVIDERS, emailProviderForRole } = require('../../dist/vendor/config/index.js');
const { FIELDS, fieldsForProvider } = require('../../dist/omega/libraries/email/constants.js');
const Marketing = require('../../dist/omega/libraries/email/marketing/index.js');
const { fakeProviderApi, withProviderApi, campaignCtx } = require('../lib/_campaign-harness.js');

const PROVIDERS_DIR = path.join(__dirname, '..', '..', 'dist', 'omega', 'libraries', 'email', 'providers');
const ROWS = Object.values(EMAIL_PROVIDERS);
const EMAIL = 'row.reader@omegajs-test.dev';

const providerFile = (id) => require(path.join(PROVIDERS_DIR, `${id}.js`));

/** Run `fn` with one role's env key unset and every other row's key set. */
async function withRoleOff(role, fn) {
  const vars = Object.fromEntries(ROWS.map((row) => [row.envKey, `${row.id}-test-key`]));

  vars[emailProviderForRole(role).envKey] = undefined;

  return await withEnv(vars, fn);
}

/** Swap every row's removeContact for a recorder; answers who was asked. */
async function removeWithRecorders(run) {
  const asked = [];
  const originals = ROWS.map((row) => [row.id, providerFile(row.id).removeContact]);

  ROWS.forEach((row) => {
    providerFile(row.id).removeContact = async () => { asked.push(row.id); return { success: true }; };
  });

  try {
    await run();
  } finally {
    originals.forEach(([id, fn]) => { providerFile(id).removeContact = fn; });
  }

  return asked;
}

function quietCtx() {
  return {
    omega: { firebase: { admin: null }, config: {} },
    isTesting: () => false,
    log: () => {},
    debug: () => {},
    warn: () => {},
    error: () => {},
  };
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

  test('a role whose row\'s env key is unset is off, and the other role still runs', async () => {
    for (const row of ROWS) {
      const asked = await withRoleOff(row.role, () => removeWithRecorders(() => new Marketing(quietCtx()).remove(EMAIL)));
      const others = ROWS.filter((other) => other.id !== row.id).map((other) => other.id);

      assert.strictEqual(asked.includes(row.id), false, `with ${row.envKey} unset the ${row.role} role must not reach ${row.id}`);
      assert.deepStrictEqual(asked.sort(), others.sort(), `with ${row.envKey} unset the other roles still run`);
    }
  });

  test('a campaign saved for the newsletter role is sent through that role alone', async () => {
    const api = fakeProviderApi();

    const result = await withProviderApi(api, (load) => campaignCtx(load).email.sendCampaign({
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
});
