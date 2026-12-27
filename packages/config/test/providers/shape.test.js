/**
 * providers.js: the one provider shape. Key presence in a role's
 * `providers` block IS the pick, never a flat `provider: 'x'` string. The
 * tri-state (absent = unset, `false` = disabled, object = chosen) is the
 * contract every single-provider role gates on, which is why it is pinned here.
 */
const assert = require('node:assert/strict');
const { describe, test, writeTree } = require('@omega.js/devkit/test');
const path = require('node:path');

const { chosenProvider, loadConfig, validateConfig } = require('../../src/index.js');
const { loadUnderCompany } = require('../lib/_under-company.js');

/** The translators a brand loads under a company that names claude, then chatgpt, so the company's own pick is the second. */
const translatorsOf = (providers) => loadUnderCompany({
  company: { translation: { providers: { claude: { from: 'company' }, chatgpt: {} } } },
  brand: providers ? { translation: { providers } } : {},
}).translation.providers;

// Each name of a job that picks one provider and has a schema rule of its own
const PROVIDER_ROWS = [
  'domain.providers.namecheap',
  'domain.providers.squarespace',
  'domain.email.providers.cloudflare',
  'domain.email.providers.squarespace',
  'domain.email.providers.privateemail',
  'devlog.providers.ghostii',
];

// What the config check says of <value> at <row>, on an otherwise valid brand
const errorsAt = (row, value) => validateConfig({
  brand: { id: 'child', name: 'Child' },
  ...row.split('.').reduceRight((inner, name) => ({ [name]: inner }), value),
}).errors;

describe('providers', () => {
  test('the present key is the chosen provider', () => {
    assert.strictEqual(chosenProvider({ namecheap: {} }), 'namecheap');
    assert.strictEqual(chosenProvider({ ghostii: { orgs: [] } }), 'ghostii');
    // An empty entry still opts in: presence is the pick, not the contents.
    assert.strictEqual(chosenProvider({ chatgpt: {} }), 'chatgpt');
  });

  test('no block, an empty block, or a non-object is nothing chosen', () => {
    assert.strictEqual(chosenProvider(undefined), null);
    assert.strictEqual(chosenProvider(null), null);
    assert.strictEqual(chosenProvider({}), null);
    assert.strictEqual(chosenProvider('cloudflare'), null);
    assert.strictEqual(chosenProvider([{ cloudflare: {} }]), null);
  });

  test('false is the deliberate off switch, and a live entry beside it wins', () => {
    assert.strictEqual(chosenProvider({ squarespace: false }), null);
    assert.strictEqual(chosenProvider({ squarespace: false, namecheap: {} }), 'namecheap');
    assert.strictEqual(chosenProvider({ namecheap: {}, squarespace: false }), 'namecheap');
  });

  test('a job\'s own default is the pick while no other name is live, unless the map turns it off', () => {
    assert.strictEqual(chosenProvider(undefined, 'claude'), 'claude');
    assert.strictEqual(chosenProvider({ chatgpt: false }, 'claude'), 'claude');
    assert.strictEqual(chosenProvider({ chatgpt: {} }, 'claude'), 'chatgpt');

    for (const off of [false, null]) {
      assert.strictEqual(chosenProvider({ claude: off }, 'claude'), null, `claude: ${off}`);
      assert.strictEqual(chosenProvider({ claude: off, chatgpt: {} }, 'claude'), 'chatgpt', `claude: ${off}, beside a live name`);
    }
  });

  // The merge keeps both levels' keys, the more specific level's last
  test('a brand\'s own provider wins over its company\'s', () => {
    const { domain } = loadUnderCompany({ company: { domain: { providers: { namecheap: {} } } }, brand: { domain: { providers: { squarespace: {} } } } });

    assert.deepStrictEqual(Object.keys(domain.providers).sort(), ['namecheap', 'squarespace'], 'both levels are in the loaded config');
    assert.strictEqual(chosenProvider(domain.providers), 'squarespace');
  });
});

describe('the pick of a loaded brand', () => {
  test('a brand naming its company\'s first provider again gets it, with the settings the company gave it', () => {
    const providers = translatorsOf({ claude: {} });

    assert.strictEqual(chosenProvider(providers), 'claude');
    assert.deepStrictEqual(providers.claude, { from: 'company' });
  });

  // Each under the company that names claude, then chatgpt
  const picks = [
    ['names none', undefined, 'chatgpt'],
    ['turns chatgpt off', { chatgpt: false }, 'claude'],
    ['turns both off', { claude: false, chatgpt: false }, null],
    ['clears chatgpt with null', { chatgpt: null }, 'claude'],
    ['names chatgpt, then claude', { chatgpt: {}, claude: {} }, 'claude'],
  ];

  for (const [what, providers, picked] of picks) {
    test(`a brand that ${what} gets ${picked || 'none'}`, () => {
      assert.strictEqual(chosenProvider(translatorsOf(providers)), picked);
    });
  }

  test('the provider a brand\'s production file names runs in a production load alone', () => {
    const root = writeTree({
      'config/omega.json5': `{
        brand: { id: 'acme', name: 'Acme' },
        translation: { providers: { claude: {} } },
      }`,
      'config/omega.production.json5': '{ translation: { providers: { chatgpt: {} } } }',
    }, 'omega-config-providers-overlay-');
    const pickedIn = (environment) => chosenProvider(loadConfig(root, undefined, { environment }).config.translation.providers);

    assert.strictEqual(pickedIn('production'), 'chatgpt');
    assert.strictEqual(pickedIn('development'), 'claude');
  });

  const websites = [
    ['its entry in the brand\'s file', 'translation: { providers: { claude: {} } }', '{}'],
    ['its own file', '', '{ translation: { providers: { claude: {} } } }'],
  ];

  for (const [where, entry, own] of websites) {
    test(`a website naming the brand's first provider again in ${where} gets it`, () => {
      const root = writeTree({
        'config/omega.json5': `{
          brand: { id: 'acme', name: 'Acme' },
          translation: { providers: { claude: {}, chatgpt: {} } },
          targets: { web: { type: 'web', ${entry} } },
        }`,
        'targets/web/config/omega.json5': own,
      }, 'omega-config-providers-website-');
      const { translation } = loadConfig(path.join(root, 'targets', 'web'), 'web').config;

      assert.strictEqual(chosenProvider(translation.providers), 'claude');
    });
  }
});

describe('the config check at a name a job picks from', () => {
  test('false is a legal value, the way to turn that provider off', () => {
    for (const row of PROVIDER_ROWS) {
      assert.deepStrictEqual(errorsAt(row, false), [], row);
    }
  });

  test('a string is still refused, naming the key', () => {
    for (const row of PROVIDER_ROWS) {
      const errors = errorsAt(row, 'on');

      assert.ok(errors.some((error) => error.startsWith(`config.${row} has wrong type: got string`)), `${row}: ${JSON.stringify(errors)}`);
    }
  });
});
