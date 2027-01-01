/**
 * Unit tests for @omega.js/config's validate module — schema validation
 * (shared + per-target refinements), the `runSchema` primitive, and error
 * formatting. (File discovery + the full resolution chain are covered by
 * load/loader.test.js.)
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/devkit/test');

const {
  validateConfig,
  runSchema,
  formatErrors,
  assertValidConfig,
  schemaDefaults,
  TARGETS,
  AMO_CATEGORIES,
} = require('../../src/index.js');
const { marketingOn, onUnlessOff } = require('../../src/env-when.js');
const { assertTargetType } = require('../../src/schema.js');
const { readUnderCompany } = require('../lib/_under-company.js');

// ─── validateConfig: shared schema ───

const VALID = { brand: { id: 'sandbox-brand', name: 'Sandbox Brand' } };


// ─── the schema is STRICT: an undeclared path fails the load ───

const UNDECLARED = 'is not a key the schema declares. Remove it, or if it is a legacy key run `npx omega migrate` at the brand root (report) and `--execute` to convert (docs/shared/config.md → Validation)';

// ─── a declared list: the strict check walks each item ───

// A brand root carrying `source` as its config/omega.json5, loaded the real way, as `target` when named
function loadStaged(source, target) {
  const fs = require('node:fs');
  const path = require('node:path');
  const { loadConfig } = require('../../src/load.js');

  const root = mkTmp('omega-config-brand-');
  fs.mkdirSync(path.join(root, 'config'));
  fs.writeFileSync(path.join(root, 'config', 'omega.json5'), source);
  return loadConfig(root, target);
}

// The valid config with `value` at one dotted path
const under = (key, value) => ({ ...VALID, ...key.split('.').reduceRight((inner, name) => ({ [name]: inner }), value) });

// ─── the unsubscribe groups of every email live under marketing ───

const GROUPS_PATH = 'marketing.campaigns.providers.sendgrid.groups';

/** Assert one finding: it names the path as the brand wrote it, and the switch that turns marketing email off. */
function assertGroupsRefusal(error, path, value) {
  assert.ok(error.startsWith(`config.${path} is ${value}`), `the path and its value: ${error}`);
  assert.ok(error.includes('marketing.campaigns.enabled: false'), `the right switch: ${error}`);
}

describe('validate', () => {
  test('minimal valid config passes', () => {
    assert.deepStrictEqual(validateConfig(VALID).errors, []);
  });

  test('missing required fields are reported', () => {
    const { errors } = validateConfig({ brand: { url: 'https://x.com' } });

    assert.ok(errors.some((e) => e.startsWith('config.brand.id is required')));
    assert.ok(errors.some((e) => e.startsWith('config.brand.name is required')));
  });

  test('match, enum, and type violations are reported', () => {
    const { errors } = validateConfig({
      brand: { id: 'Not A Slug', name: 'X' },
      theme: { appearance: 'neon' },
      payment: { products: { basic: {} } },
    });

    assert.ok(errors.some((e) => e.includes('config.brand.id') && e.includes('does not match')));
    assert.ok(errors.some((e) => e.includes('config.theme.appearance') && e.includes('must be one of [system, light, dark]')));
    assert.ok(errors.some((e) => e.includes('config.payment.products has wrong type')));
  });

  test('a payment.currency that is no currency code in capitals is refused, the message naming the key', () => {
    const errorsOf = (currency) => validateConfig({ ...VALID, payment: { currency } }).errors;

    for (const currency of ['euro', 'eur']) {
      const errors = errorsOf(currency);
      assert.strictEqual(errors.length, 1, `${currency}: ${errors.join('\n')}`);
      assert.ok(errors[0].startsWith('config.payment.currency '), errors[0]);
    }
    assert.deepStrictEqual(['EUR', 'JPY'].map((currency) => errorsOf(currency)), [[], []]);
  });

  test('a currency omega does not sell in, and three capitals that are none, are each refused with the reason', () => {
    const errorsOf = (currency) => validateConfig({ ...VALID, payment: { currency } }).errors;
    const counted = (currency) => [`config.payment.currency "${currency}" is not a currency omega sells in: the payment services count it in different ways`];

    for (const currency of ['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND', 'ISK', 'UGX']) {
      assert.deepStrictEqual(errorsOf(currency), counted(currency));
    }
    assert.deepStrictEqual(errorsOf('ABC'), ['config.payment.currency "ABC" is no currency: write its three capital letters, such as USD']);
  });

  test('an empty payment.currency in a brand\'s file is refused at the load, never taken for one that is not written', () => {
    const { errors } = readUnderCompany({ brand: { payment: { currency: '' } } });

    assert.strictEqual(errors.length, 1, errors.join(' | '));
    assert.ok(errors[0].startsWith('config.payment.currency '), errors[0]);
  });

  test('email identity keys are optional but typed when present', () => {
    // The email path reads these instead of carrying a built-in identity
    // (docs/backend/email-system.md → "Identity is config, or it is an error").
    const configured = validateConfig({
      ...VALID,
      brand: {
        ...VALID.brand,
        contact: {
          email: 'hello@sandbox.example',
          carbonCopy: [{ email: 'audit@sandbox.example', name: 'Audit' }],
        },
        images: { wordmark: 'https://x.com/wordmark.png' },
      },
    });

    assert.deepStrictEqual(configured.errors, []);
    assert.deepStrictEqual(validateConfig(VALID).errors, []);

    const { errors } = validateConfig({
      ...VALID,
      brand: { ...VALID.brand, contact: { carbonCopy: 'not-an-array' } },
    });

    assert.ok(errors.some((e) => e.includes('config.brand.contact.carbonCopy has wrong type')));
  });

  test('brand.contact.person is not a key: a config carrying it fails the load', () => {
    const { errors } = validateConfig({
      ...VALID,
      brand: { ...VALID.brand, contact: { email: 'hello@sandbox.example', person: { name: 'Jane Doe, CEO' } } },
    });

    assert.deepStrictEqual(errors, [`config.brand.contact.person.name ${UNDECLARED}`]);
  });

  test('parent is not a key, and its last meaning is company.webhooks', () => {
    // Every shape of it fails like any unknown key: the loader knows no old
    // name, and `omega migrate` is what names the new home.
    for (const value of [false, 'self', 'https://api.example.com', true]) {
      const { errors } = validateConfig({ ...VALID, parent: value });
      assert.ok(errors.some((e) => e.startsWith('config.parent is not a key the schema declares') && e.includes('npx omega migrate')), `parent: ${value} fails the load`);
      assert.ok(!errors.some((e) => e.includes('company.webhooks')), 'the loader carries no legacy knowledge');
    }

    // The successor: a typed boolean inside the company block, default true.
    assert.deepStrictEqual(validateConfig({ ...VALID, company: { id: 'itw-creative-works', webhooks: false } }).errors, []);
    assert.ok(validateConfig({ ...VALID, company: { id: 'itw-creative-works', webhooks: 'no' } }).errors
      .some((e) => e.includes('config.company.webhooks has wrong type')));
  });

  test('company: the id is the one typed key, and the rest is resolved', () => {
    assert.deepStrictEqual(validateConfig({ ...VALID, company: { id: 'itw-creative-works' } }).errors, []);
    assert.deepStrictEqual(validateConfig({ ...VALID, company: { id: 'self' } }).errors, []);

    const { errors } = validateConfig({ ...VALID, company: { id: 42 } });
    assert.ok(errors.some((e) => e.includes('config.company.id has wrong type')));
  });

  test('auth.signup.maxPerIpPerDay is a positive integer (backend rule)', () => {
    const opts = { target: 'backend' };

    // A brand raising the per-IP cap (shared NAT/CGNAT/VPN egress)
    assert.deepStrictEqual(validateConfig({ ...VALID, auth: { signup: { maxPerIpPerDay: 25 } } }, opts).errors, []);
    // Absent = the framework default (2) applies
    assert.deepStrictEqual(validateConfig(VALID, opts).errors, []);

    for (const value of [0, -1, 2.5]) {
      const { errors } = validateConfig({ ...VALID, auth: { signup: { maxPerIpPerDay: value } } }, opts);
      assert.ok(errors.some((e) => e.includes('config.auth.signup.maxPerIpPerDay')), `${value} must fail validation; the cap is a positive integer`);
    }

    const { errors } = validateConfig({ ...VALID, auth: { signup: { maxPerIpPerDay: '2' } } }, opts);
    assert.ok(errors.some((e) => e.includes('config.auth.signup.maxPerIpPerDay has wrong type') && e.includes('integer')));
  });

  test('usage.signedOut.maxPerDay: a backend that names none has 2000, one it names is used, and anything but a whole number over 0 fails its load', () => {
    const key = 'config.usage.signedOut.maxPerDay';
    const load = (usage) => loadStaged(`{ brand: { id: 'acme', name: 'Acme' }, targets: { backend: { type: 'backend'${usage} } } }`, 'backend');
    const loadWith = (value) => load(`, usage: { signedOut: { maxPerDay: ${value} } }`);

    const unset = load('');
    assert.deepStrictEqual(unset.errors, []);
    assert.strictEqual(unset.config.usage?.signedOut?.maxPerDay, 2000);

    const named = loadWith(50000);
    assert.deepStrictEqual(named.errors, []);
    assert.strictEqual(named.config.usage.signedOut.maxPerDay, 50000);

    for (const [value, finding] of [
      ['0', `${key} 0 is below the minimum 1`],
      ['-1', `${key} -1 is below the minimum 1`],
      ['\'10\'', `${key} has wrong type: got string, expected integer`],
      ['false', `${key} has wrong type: got boolean, expected integer`],
      ['null', `${key} has wrong type: got null, expected integer`],
    ]) {
      const { errors } = loadWith(value);
      assert.strictEqual(errors.length, 1, `${value}: ${errors.join(' | ')}`);
      assert.ok(errors[0].startsWith(finding), errors[0]);
    }
  });

  test('git.maxFileMb: a brand that names none has 1, one it names is used, and anything but a whole number over 0 fails the load', () => {
    const load = (git) => loadStaged(`{ brand: { id: 'acme', name: 'Acme' }${git} }`);
    const loadWith = (value) => load(`, git: { maxFileMb: ${value} }`);

    const unset = load('');
    assert.deepStrictEqual(unset.errors, []);
    assert.strictEqual(unset.config.git?.maxFileMb, 1);

    const named = loadWith(4);
    assert.deepStrictEqual(named.errors, []);
    assert.strictEqual(named.config.git.maxFileMb, 4);

    for (const [value, finding] of [
      ['0', 'config.git.maxFileMb 0 is below the minimum 1'],
      ['1.5', 'config.git.maxFileMb has wrong type: got number, expected integer'],
      ['\'4\'', 'config.git.maxFileMb has wrong type: got string, expected integer'],
    ]) {
      const { errors } = loadWith(value);
      assert.strictEqual(errors.length, 1, `${value}: ${errors.join(' | ')}`);
      assert.ok(errors[0].startsWith(finding), errors[0]);
    }
  });

  test('connections.<provider>.max is a positive whole number, on a packaged provider and a brand\'s own', () => {
    for (const provider of ['google', 'house-sso']) {
      for (const max of [0, 1.5]) {
        const { errors } = validateConfig({ ...VALID, connections: { [provider]: { enabled: true, max } } });

        assert.ok(errors.some((e) => e.includes(`connections.${provider}.max`)), `max: ${max} on ${provider} is refused naming the key: ${errors.join(' | ')}`);
      }
    }

    const raised = validateConfig({ ...VALID, connections: { google: { enabled: true, max: 2 }, 'house-sso': { enabled: true, max: 2 } } });

    assert.deepStrictEqual(raised.errors, [], 'max: 2 passes');
  });

  test('the max default is 1 on each packaged provider', () => {
    const connections = schemaDefaults().connections;

    for (const [provider, entry] of Object.entries(connections)) {
      assert.strictEqual(entry.max, 1, `${provider} resolves one account per user unless the brand raises it`);
    }
  });

  test('match/enum only run on present values — null/empty ids are silent', () => {
    const { errors } = validateConfig({
      ...VALID,
      analytics: { providers: { google: { id: null }, meta: { id: null } } },
    });

    assert.deepStrictEqual(errors, []);
  });

  test('translation section: valid shape passes, providers block + types enforced', () => {
    assert.deepStrictEqual(validateConfig({
        ...VALID,
        translation: { enabled: true, default: 'en', languages: ['es', 'fr'], providers: { claude: {} }, include: ['**', '!blog/**'] },
      }).errors, []);

    const { errors } = validateConfig({
      ...VALID,
      translation: { languages: 'es', providers: 'chatgpt' },
    });

    assert.ok(errors.some((e) => e.includes('config.translation.languages has wrong type')));
    assert.ok(errors.some((e) => e.includes('config.translation.providers has wrong type')));
  });

  test('a section no rule names itself refuses any value but an object, and leaves false to its reader', () => {
    const errorsOf = (extra) => validateConfig({ ...VALID, ...extra }).errors;

    assert.deepStrictEqual(errorsOf({ node: 24 }), ['config.node has wrong type: got number, expected object']);
    assert.deepStrictEqual(errorsOf({ theme: 'classy' }), ['config.theme has wrong type: got string, expected object']);
    assert.deepStrictEqual(errorsOf({ search: { providers: 'searchConsole' } }), ['config.search.providers has wrong type: got string, expected object']);
    assert.deepStrictEqual(errorsOf({ translation: false }), []);
  });

  test('a desktop target takes `releases: false`, its off switch, and refuses a number naming the key', () => {
    const errorsOf = (releases) => validateConfig({ ...VALID, releases }, { target: 'desktop' }).errors;

    assert.deepStrictEqual(errorsOf(false), []);
    const refused = errorsOf(24);
    assert.strictEqual(refused.length, 1);
    assert.match(refused[0], /^config\.releases has wrong type: got number/);
  });

  test('a section with an on/off switch takes `false` and no other bare value, and one with no switch refuses it', () => {
    const errorsOf = (key, value) => validateConfig(under(key, value), { target: 'web' }).errors;

    for (const key of ['account', 'seo', 'blog', 'devlog', 'directory', 'reviews', 'edge.providers.cloudflare', 'imagemin']) {
      assert.deepStrictEqual(errorsOf(key, false), [], `${key}: false`);

      for (const value of [true, 24, 'off']) {
        const refused = errorsOf(key, value);
        assert.strictEqual(refused.length, 1, `${key}: ${JSON.stringify(value)} is one finding, got ${JSON.stringify(refused)}`);
        assert.ok(refused[0].startsWith(`config.${key} has wrong type: got ${typeof value}`), refused[0]);
      }
    }

    for (const key of ['marketing', 'client']) {
      assert.ok(errorsOf(key, false).some((e) => e.startsWith(`config.${key} has wrong type: got boolean`)), `${key}: false is refused by name`);
    }
  });

  test('imagemin and reviews hold a boolean switch and stay open to their other keys', () => {
    for (const key of ['imagemin', 'reviews']) {
      const errorsOf = (section) => validateConfig({ ...VALID, [key]: section }, { target: 'web' }).errors;

      assert.deepStrictEqual(errorsOf({ enabled: false, anything: { of: 'its own' } }), []);
      assert.ok(errorsOf({ enabled: 'no' }).some((e) => e.startsWith(`config.${key}.enabled has wrong type: got string`)), `${key}.enabled is typed`);
    }
  });

  test('a list of text refuses an item that is not text, naming its position', () => {
    const include = (value) => validateConfig({ ...VALID, translation: { include: value } }).errors;

    assert.deepStrictEqual(include([1]), ['config.translation.include[0] has wrong type: got number, expected string']);
    assert.deepStrictEqual(include(['**', null]), ['config.translation.include[1] has wrong type: got null, expected string']);
    for (const value of [['**', '!blog/**'], true, false]) assert.deepStrictEqual(include(value), []);

    // A key that takes one word or a list: only the list has items to judge
    const arch = (value) => validateConfig({ ...VALID, platforms: { mac: { arch: value } } }, { target: 'desktop' }).errors;

    assert.deepStrictEqual(arch('universal'), []);
    assert.deepStrictEqual(arch([1]), ['config.platforms.mac.arch[0] has wrong type: got number, expected string']);
  });

  test('monitoring + marketing in the new shape validate clean, and their role-level keys stay put', () => {
    assert.deepStrictEqual(validateConfig({
        ...VALID,
        monitoring: {
          enabled: true,
          providers: { sentry: { org: 'acme-co', dsn: 'https://x@sentry.test/1', sampleRate: 1, scrubEmail: false, bundlePatterns: ['/assets/js/'] } },
        },
        marketing: {
          campaigns: { enabled: true, providers: { sendgrid: { listId: 'lst_1' } } },
          newsletter: { enabled: false, providers: { beehiiv: { publicationId: 'pub_1' } }, content: [{ tone: 'practical' }] },
          prune: { enabled: true },
        },
      }).errors, []);

    // …and the provider-hung leaves are typed, so a wrong shape still fails
    const { errors } = validateConfig({
      ...VALID,
      monitoring: { providers: { sentry: { dsn: 'sentry.test/1', sampleRate: 2 } } },
      marketing: { campaigns: { enabled: 'yes', providers: { sendgrid: { listId: 42 } } } },
    });

    assert.ok(errors.some((e) => e.includes('config.monitoring.providers.sentry.dsn') && e.includes('does not match')));
    assert.ok(errors.some((e) => e.includes('config.monitoring.providers.sentry.sampleRate') && e.includes('above the maximum')));
    assert.ok(errors.some((e) => e.includes('config.marketing.campaigns.enabled has wrong type')));
    assert.ok(errors.some((e) => e.includes('config.marketing.campaigns.providers.sendgrid.listId has wrong type')));
  });

  test('false or null over the unsubscribe groups is one error naming the path and the right switch', () => {
    const steps = GROUPS_PATH.split('.').map((_, index, names) => names.slice(0, index + 1).join('.'));
    // `marketing: false` is a wrong type besides, a case of its own below
    const written = [...steps.slice(1).map((path) => [path, false]), ...steps.map((path) => [path, null])];

    for (const [path, value] of written) {
      const { errors } = validateConfig(under(path, value));

      assert.strictEqual(errors.length, 1, `${path}: ${value} is one finding, got ${JSON.stringify(errors)}`);
      assertGroupsRefusal(errors[0], path, value);
    }
  });

  test('marketing: false keeps its wrong-type error and names the right switch beside it', () => {
    const { errors } = validateConfig(under('marketing', false));

    assert.strictEqual(errors.length, 2, JSON.stringify(errors));
    assert.ok(errors.some((e) => e.startsWith('config.marketing has wrong type: got boolean')), JSON.stringify(errors));
    assertGroupsRefusal(errors.find((e) => !e.includes('wrong type')), 'marketing', false);
  });

  test('marketing turned off at its switch passes, with the groups or without, and so does every other part of it off', () => {
    const passing = [
      { marketing: { campaigns: { enabled: false } } },
      { marketing: { campaigns: { enabled: false, providers: { sendgrid: { groups: { orders: 16223 } } } } } },
      {},
      { marketing: { newsletter: false } },
      { marketing: { prune: false } },
      { marketing: { newsletter: { providers: { beehiiv: false } } } },
    ];

    for (const config of passing) assert.deepStrictEqual(validateConfig({ ...VALID, ...config }).errors, [], JSON.stringify(config));
  });

  test('the cart reminders and each list\'s own recurring campaigns take `false` as their off switch, and a wrong spelling there is refused by its path', () => {
    for (const [path, isOn] of [
      ['payment.cartReminders', (config) => onUnlessOff('payment.cartReminders.enabled')(config)],
      ['marketing.campaigns.recurring', (config) => marketingOn('campaigns.recurring')(config)],
      ['marketing.newsletter.recurring', (config) => marketingOn('newsletter.recurring')(config)],
    ]) {
      const off = under(path, false);

      assert.deepStrictEqual(validateConfig(off).errors, [], `${path}: false`);
      assert.strictEqual(isOn(off), false, `${path}: false turns it off`);
      assert.deepStrictEqual(validateConfig(under(path, { enabled: false, enable: true })).errors, [`config.${path}.enable ${UNDECLARED}`]);
    }
  });

  test('a target\'s own line over the shared groups fails that target\'s load', () => {
    const { errors } = loadStaged(`{
      brand: { id: 'sandbox-brand', name: 'Sandbox Brand' },
      marketing: { campaigns: { providers: { sendgrid: { groups: { orders: 16223 } } } } },
      targets: { backend: { type: 'backend', marketing: { campaigns: { providers: { sendgrid: false } } } } },
    }`, 'backend');

    assert.strictEqual(errors.length, 1, JSON.stringify(errors));
    assertGroupsRefusal(errors[0], 'marketing.campaigns.providers.sendgrid', false);
  });

  test('devlog + seo are schema-known optional objects (manager-read sections)', () => {
    assert.deepStrictEqual(validateConfig({ ...VALID, devlog: { enabled: true, providers: { ghostii: { orgs: ['x'] } } }, seo: { github: { content: [] } } }).errors, []);

    const { errors } = validateConfig({ ...VALID, devlog: 'yes', seo: [1] });
    assert.ok(errors.some((e) => e.includes('config.devlog has wrong type')));
    assert.ok(errors.some((e) => e.includes('config.seo has wrong type')));
  });

  test('dataRequest is not a key, at the top or in a target: a config carrying it fails the load and names the migration', () => {
    const block = '{ queries: [{ collection: "essays", where: [["owner", "==", "{uid}"]] }] }';
    const load = (top, inTarget) => loadStaged(`{ brand: { id: 'acme', name: 'Acme' }${top}, targets: { backend: { type: 'backend'${inTarget} } } }`, 'backend');

    for (const { errors } of [load(`, dataRequest: ${block}`, ''), load('', `, dataRequest: ${block}`)]) {
      assert.strictEqual(errors.length, 1, errors.join('\n'));
      assert.ok(errors[0].startsWith('config.dataRequest') && errors[0].includes('npx omega migrate'), errors[0]);
    }
  });

  test('the manager-level sections are shared keys: a website-only brand carries them at the top level', () => {
    // The manager reads these at brand level UNFOLDED (manage.js loads the brand
    // config with no target), so a brand whose only target is web still needs a
    // home for them, and adding targets.backend just to hold them would falsely
    // enable the target.
    const websiteOnly = {
      ...VALID,
      targets: { web: { type: 'web' } },
      repo: { owner: 'itw-creative-works' },
      reviews: { enabled: true, sites: ['trustpilot.com'] },
      marketing: { campaigns: { enabled: true, providers: { sendgrid: { listId: 'lst_1' } } }, prune: { enabled: true } },
      blog: { enabled: false },
    };

    assert.deepStrictEqual(validateConfig(websiteOnly).errors, []);
    assert.deepStrictEqual(validateConfig(websiteOnly, { target: 'web' }).errors, []);

    // Shared keys are TYPED shared too: no backend target needed to catch a shape mistake.
    const { errors } = validateConfig({ ...VALID, repo: 'itw', reviews: 'yes', marketing: [1], blog: 'on' });
    assert.ok(errors.some((e) => e.includes('config.repo has wrong type')));
    assert.ok(errors.some((e) => e.includes('config.reviews has wrong type')));
    assert.ok(errors.some((e) => e.includes('config.marketing has wrong type')));
    assert.ok(errors.some((e) => e.includes('config.blog has wrong type')));
  });

  test('directory + sponsorships are shared keys, typed shared, and secret-free', () => {
    // The manager's directory service reads both at brand level, unfolded.
    const participating = {
      ...VALID,
      targets: { web: { type: 'web' } },
      company: { id: 'itw-creative-works' },
      directory: { enabled: true },
      sponsorships: {
        acceptable: ['tech'],
        unacceptable: ['gambling'],
        prices: { 'guest-post': 70, 'link-insertion': 50 },
      },
    };

    assert.deepStrictEqual(validateConfig(participating).errors, []);
    assert.deepStrictEqual(validateConfig(participating, { target: 'web' }).errors, []);

    const { errors } = validateConfig({
      ...VALID,
      directory: { enabled: 'yes' },
      sponsorships: { acceptable: 'tech', unacceptable: 'gambling', prices: [70] },
    });
    assert.ok(errors.some((e) => e.includes('config.directory.enabled has wrong type')));
    assert.ok(errors.some((e) => e.includes('config.sponsorships.acceptable has wrong type')));
    assert.ok(errors.some((e) => e.includes('config.sponsorships.unacceptable has wrong type')));
    assert.ok(errors.some((e) => e.includes('config.sponsorships.prices has wrong type')));

    // The entry is pushed into a world-readable collection: the secret-shape
    // guard is the hard floor on what a brand can put in these sections.
    const secret = validateConfig({ ...VALID, sponsorships: { apiSecret: 'sk_live_x' } });
    assert.ok(secret.errors.some((e) => e.includes('config.sponsorships.apiSecret looks like a secret')));
  });

  test('an unrecognized top-level key is an error: the six manager sections are NAMED keys', () => {
    assert.deepStrictEqual(validateConfig({ ...VALID, bogusSection: { a: 1 } }).errors, ['config.bogusSection.a is not a key the schema declares. Remove it, or if it is a legacy key run `npx omega migrate` at the brand root (report) and `--execute` to convert (docs/shared/config.md → Validation)']);

    // A secret-shaped key still bounces as a secret alongside a bogus one
    const { errors } = validateConfig({
      ...VALID,
      bogusSection: { a: 1 },
      payment: { providers: { stripe: { apiSecret: 'x' } } },
    });
    assert.ok(errors.some((e) => e.includes('config.payment.providers.stripe.apiSecret looks like a secret')));
  });

  // ─── validateConfig: targets sanity ───
  test('every entry declares a type, and the KEY is only a name', () => {
    const { errors } = validateConfig({
      ...VALID,
      targets: {
        web: { type: 'web' },
        untyped: {},
        admin: { type: 'website' },
        backend: true,
      },
    });

    assert.ok(errors.some((e) => e.includes('config.targets.untyped must declare `type`')));
    assert.ok(errors.some((e) => e.includes('config.targets.admin must declare `type`') && e.includes('"website"')));
    assert.ok(errors.some((e) => e.includes('config.targets.backend must be an object declaring its type')));
    assert.strictEqual(errors.length, 3);
  });

  test('the retired instance ARRAY names its replacement, a sibling key', () => {
    const { errors } = validateConfig({
      ...VALID,
      targets: { web: [{ id: 'main' }, { id: 'admin' }] },
    });

    assert.ok(errors.some((e) => e.includes('config.targets.web is an array')
        && e.includes('sibling key')
        && e.includes('docs/shared/breaking-changes.md 2026-09-11')), `the array form must bounce with the migration pointer: ${errors.join(' | ')}`);
  });

  test('a key that is not a dir-safe slug is an error, since the name IS the folder', () => {
    const { errors } = validateConfig({
      ...VALID,
      targets: { 'Admin Console': { type: 'web' } },
    });

    assert.ok(errors.some((e) => e.includes('config.targets.Admin Console is not a usable target name')));
    assert.strictEqual(errors.length, 1);
  });

  test('any NAME is legal when its type is, so targets/website is a brand\'s own choice', () => {
    assert.deepStrictEqual(validateConfig({ ...VALID, targets: { website: { type: 'web' }, community: { type: 'web' }, api: { type: 'custom' } } }).errors, []);
  });

  test('all canonical types are accepted (mobile stays reserved but valid)', () => {
    const targets = Object.fromEntries(TARGETS.map((t) => [t, { type: t }]));

    assert.deepStrictEqual(validateConfig({ ...VALID, targets }).errors, []);
  });

  // Two of them would deploy their functions into one Google project; a server deploys none
  test('two Firebase backends are one WARNING that names both, and any other pair is none', () => {
    const firebase = { type: 'backend' };
    const server = { type: 'backend', projectType: 'custom' };
    const judged = (targets) => validateConfig({ ...VALID, targets });
    const clean = { errors: [], warnings: [] };

    for (const targets of [{ backend: firebase }, { backend: firebase, server }, { server, backend: firebase }, { server, worker: server }]) {
      assert.deepStrictEqual(judged(targets), clean, Object.keys(targets).join(' + '));
    }
    assert.deepStrictEqual(judged({ backend: firebase, server, eu: { ...firebase, projectType: 'firebase' } }), {
      errors: [],
      warnings: ['config.targets declares 2 Firebase backends (backend, eu): more than one is unsupported for now (Cloud Functions = one project surface per brand)'],
    });
  });

  // ─── validateConfig: per-target refinements ───
  test('target refinements only apply with options.target', () => {
    const config = { ...VALID, startup: { mode: 'invisible' } };

    // Shared-only, a desktop key is just a key nobody declared
    assert.deepStrictEqual(validateConfig(config).errors.map((e) => e.split(' ')[0]), ['config.startup.mode']);

    const { errors } = validateConfig(config, { target: 'desktop' });
    assert.ok(errors.some((e) => e.includes('config.startup.mode') && e.includes('must be one of [normal, hidden]')));
  });

  test('desktop remoteScripts is a declared key: the opt-in shape passes, wrong types are reported', () => {
    const armed = { ...VALID, remoteScripts: { enabled: true, url: 'https://acme.example.com/data/scripts/main.js' } };
    assert.deepStrictEqual(validateConfig(armed, { target: 'desktop' }).errors, []);

    const { errors } = validateConfig(
      { ...VALID, remoteScripts: { enabled: 'yes', url: 'ftp://acme.example.com/main.js' } },
      { target: 'desktop' },
    );
    assert.ok(errors.some((e) => e.includes('config.remoteScripts.enabled has wrong type')));
    assert.ok(errors.some((e) => e.includes('config.remoteScripts.url') && e.includes('does not match')));
  });

  test('desktop releases.enabled is a declared key: booleans pass, a string bounces', () => {
    const gated = { ...VALID, releases: { enabled: false } };
    assert.deepStrictEqual(validateConfig(gated, { target: 'desktop' }).errors, []);

    const { errors } = validateConfig(
      { ...VALID, releases: { enabled: 'nope' } },
      { target: 'desktop' },
    );
    assert.ok(errors.some((e) => e.includes('config.releases.enabled has wrong type')));
  });

  test('extension listings are declared keys: valid urls pass, a non-url bounces', () => {
    const listed = {
      ...VALID,
      listings: {
        chrome: { url: 'https://chromewebstore.google.com/detail/x', state: 'live' },
        firefox: { url: 'https://addons.mozilla.org/x' },
        edge: { url: 'https://microsoftedge.microsoft.com/addons/x' },
      },
    };
    assert.deepStrictEqual(validateConfig(listed, { target: 'extension' }).errors, []);

    const { errors } = validateConfig(
      { ...VALID, listings: { chrome: { url: 'not-a-url' } } },
      { target: 'extension' },
    );
    assert.ok(errors.some((e) => e.includes('config.listings.chrome.url') && e.includes('does not match')));
  });

  test('extension listing IDS are declared keys beside the url, one home for the store identifier', () => {
    // A store item id is public by design (it is IN the listing URL), so it lives
    // in config beside the url it belongs to, never in .env, which holds secrets.
    const identified = {
      ...VALID,
      listings: {
        chrome: { id: 'abcdefghijklmnopabcdefghijklmnop', publisher: '11111111-2222-3333-4444-555555555555', url: 'https://chromewebstore.google.com/detail/x' },
        firefox: { id: 'extension@acme.com' },
        edge: { id: '11111111-2222-3333-4444-555555555555' },
      },
    };
    assert.deepStrictEqual(validateConfig(identified, { target: 'extension' }).errors, []);

    const { errors } = validateConfig(
      { ...VALID, listings: { chrome: { id: 12345 } } },
      { target: 'extension' },
    );
    assert.ok(errors.some((e) => e.includes('config.listings.chrome.id has wrong type')));
  });

  test('extension categories are AMO slugs: the live list passes, anything else names the list', () => {
    // The first Firefox publish sends these to addons.mozilla.org verbatim, so a
    // slug AMO does not know is a submission that fails at the store instead of
    // in the build. Every live slug validates, because the list IS the schema's.
    assert.deepStrictEqual(validateConfig({ ...VALID, categories: AMO_CATEGORIES }, { target: 'extension' }).errors, []);

    const { errors } = validateConfig(
      { ...VALID, categories: ['alerts-updates', 'productivity'] },
      { target: 'extension' },
    );
    assert.ok(errors.some((e) => e.includes('config.categories') && e.includes('"productivity"') && e.includes('alerts-updates')));

    const typed = validateConfig({ ...VALID, categories: 'alerts-updates' }, { target: 'extension' });
    assert.ok(typed.errors.some((e) => e.includes('config.categories has wrong type')));
  });

  test('unknown options.target throws (programmer error, not a config error)', () => {
    assert.throws(() => validateConfig(VALID, { target: 'website' }), { message: `Unknown target "website": must be one of [${TARGETS.join(', ')}]` });
  });

  // ─── assertTargetType: the one target-type check ───
  test('assertTargetType accepts every type in TARGETS', () => {
    for (const type of TARGETS) assert.equal(assertTargetType(type), undefined);
  });

  test('assertTargetType refuses a word outside TARGETS with the one message', () => {
    assert.throws(() => assertTargetType('website'), { message: `Unknown target "website": must be one of [${TARGETS.join(', ')}]` });
  });

  // ─── validateConfig: secrets ───
  test('secret-shaped keys are validation errors', () => {
    const { errors } = validateConfig({ ...VALID, payment: { providers: { stripe: { apiSecret: 'x' } } } });

    assert.ok(errors.some((e) => e.includes('config.payment.providers.stripe.apiSecret looks like a secret')));
  });

  // ─── validateConfig: a product price is a whole number ───
  test('a whole-number price catalog passes with no word, at every frequency and for `once`', () => {
    const { errors, warnings } = validateConfig({
      ...VALID,
      payment: {
        products: [
          { id: 'premium', type: 'subscription', unitAmount: { monthly: 999, annually: 9999 } },
          { id: 'credits', type: 'one-time', unitAmount: { once: 4999 } },
          { id: 'basic', type: 'subscription' },
        ],
      },
    });

    assert.deepStrictEqual({ errors, warnings }, { errors: [], warnings: [] });
  });

  test('an object-shaped price is refused, naming the product and the key', () => {
    // The two sides do not read `{ amount: N }` alike, so no reader may ever meet it
    const { errors } = validateConfig({
      ...VALID,
      payment: {
        products: [{ id: 'credits', type: 'one-time', unitAmount: { once: { amount: 4999 } } }],
      },
    });

    assert.strictEqual(errors.length, 1, errors.join(' | '));
    assert.ok(errors[0].includes('config.payment.products'), errors[0]);
    assert.ok(errors[0].includes('credits'), errors[0]);
    assert.ok(errors[0].includes('once'), errors[0]);
  });

  test('a subscription price carrying the same object shape is refused too', () => {
    const { errors } = validateConfig({
      ...VALID,
      payment: { products: [{ id: 'premium', type: 'subscription', unitAmount: { monthly: { amount: 999 }, annually: 9999 } }] },
    });

    assert.strictEqual(errors.length, 1, errors.join(' | '));
    assert.ok(errors[0].includes('monthly'), errors[0]);
  });

  test('a key a product does not have is refused by its path, an old price and a misspelled one alike, never read as a free plan', () => {
    const errorsOf = (extra) => validateConfig({ ...VALID, payment: { products: [{ id: 'plus', type: 'subscription', ...extra }] } }).errors;

    for (const [extra, path] of [
      [{ prices: { monthly: 9.99 } }, 'payment.products[0].prices.monthly'],
      [{ unitAmuont: { monthly: 999 } }, 'payment.products[0].unitAmuont.monthly'],
      [{ unitAmount: { monthly: 999 }, taglin: 'for daily writers' }, 'payment.products[0].taglin'],
    ]) {
      assert.deepStrictEqual(errorsOf(extra), [`config.${path} ${UNDECLARED}`]);
    }
  });

  // ─── validateConfig: every address can be read ───
  test('an address nobody can read is refused where it is typed, and one with a path passes', () => {
    const errorsFor = (brandUrl, webUrl) => validateConfig({
      ...VALID,
      brand: { ...VALID.brand, url: brandUrl },
      targets: { web: { type: 'web', url: webUrl } },
    }).errors;

    assert.deepStrictEqual(errorsFor('https://exa mple.com', 'https://'), [
      'config.brand.url "https://exa mple.com" is no web address: write it whole, such as https://example.com',
      'config.targets.web.url "https://" is no web address: write it whole, such as https://example.com',
    ]);
    assert.deepStrictEqual(errorsFor('https://example.com', 'https://www.example.com/shop'), []);
  });

  // ─── validateConfig: authDomain is the brand's own host ───
  test('an authDomain equal to the brand host passes (the playground shape)', () => {
    const { errors } = validateConfig({
      ...VALID,
      brand: { ...VALID.brand, url: 'https://playground.omegajs.dev' },
      cloud: { provider: 'firebase', config: { projectId: 'omegajs-playground', authDomain: 'playground.omegajs.dev' } },
    });

    assert.deepStrictEqual(errors, []);
  });

  test('an authDomain typed as the brand\'s whole address passes, and one with a port is refused', () => {
    const errorsFor = (authDomain) => validateConfig({
      ...VALID,
      brand: { ...VALID.brand, url: 'https://example.com' },
      cloud: { provider: 'firebase', config: { projectId: 'acme-app', authDomain } },
    }).errors;

    assert.deepStrictEqual(errorsFor('https://example.com/'), []);

    const refused = errorsFor('example.com:8080');
    assert.strictEqual(refused.length, 1);
    assert.ok(refused[0].startsWith('config.cloud.config.authDomain "example.com:8080" is not this brand\'s host "example.com"'), refused[0]);
  });

  test('a firebaseapp.com authDomain hard-fails, naming the self-hosted requirement', () => {
    const { errors } = validateConfig({
      ...VALID,
      brand: { ...VALID.brand, url: 'https://playground.omegajs.dev' },
      cloud: { provider: 'firebase', config: { projectId: 'omegajs-playground', authDomain: 'omegajs-playground.firebaseapp.com' } },
    });

    assert.strictEqual(errors.length, 1);
    assert.ok(errors[0].includes('config.cloud.config.authDomain'));
    assert.ok(errors[0].includes('firebaseapp.com'));
    assert.ok(errors[0].includes('/__/auth/*'), 'the message says self-hosting is the requirement');
  });

  test('an authDomain on another host fails, naming both values', () => {
    const { errors } = validateConfig({
      ...VALID,
      brand: { ...VALID.brand, url: 'https://playground.omegajs.dev' },
      cloud: { provider: 'firebase', config: { projectId: 'omegajs-playground', authDomain: 'auth.other.example' } },
    });

    assert.strictEqual(errors.length, 1);
    assert.ok(errors[0].includes('auth.other.example'), 'the configured value');
    assert.ok(errors[0].includes('playground.omegajs.dev'), 'the brand host');
  });

  // The authDomain is a BRAND fact: one Firebase project, shared by every instance
  // a brand runs, so the comparison reads brand.url and never the instance's own
  // top-level `url`, which a multi-instance target derives from the instance id.
  test('authDomain compares against the BRAND host, never the instance url', () => {
    const base = {
      ...VALID,
      brand: { ...VALID.brand, url: 'https://playground.omegajs.dev' },
      cloud: { provider: 'firebase', config: { projectId: 'omegajs-playground', authDomain: 'playground.omegajs.dev' } },
    };

    assert.deepStrictEqual(validateConfig({ ...base, url: 'https://admin.omegajs.dev' }, { target: 'web' }).errors, [], "an instance's url does not turn the brand's own authDomain into a mismatch");

    // ... and it licenses nothing either: an authDomain on the INSTANCE host is
    // still the mismatch it was, named against the brand host
    const onInstanceHost = validateConfig({
      ...base,
      url: 'https://admin.omegajs.dev',
      cloud: { provider: 'firebase', config: { projectId: 'omegajs-playground', authDomain: 'admin.omegajs.dev' } },
    }, { target: 'web' });

    assert.strictEqual(onInstanceHost.errors.length, 1);
    assert.ok(onInstanceHost.errors[0].includes('playground.omegajs.dev'), 'the brand host is what it names');
  });

  test('an absent authDomain passes, and a demo-* project is exempt', () => {
    const absent = validateConfig({
      ...VALID,
      brand: { ...VALID.brand, url: 'https://sandbox-brand.example.com' },
      cloud: { provider: 'firebase', config: { projectId: 'demo-sandbox-brand' } },
    });
    assert.deepStrictEqual(absent.errors, []);

    // demo-* is emulator-only: no real project, no redirect sign-in
    const demo = validateConfig({
      ...VALID,
      brand: { ...VALID.brand, url: 'https://sandbox-brand.example.com' },
      cloud: { provider: 'firebase', config: { projectId: 'demo-sandbox-brand', authDomain: 'demo-sandbox-brand.firebaseapp.com' } },
    });
    assert.deepStrictEqual(demo.errors, []);
  });

  test('`targets.web.meta.index` is LIVE, the site-wide default of the page flag', () => {
    // Authored shape: nothing in the block is a retired key.
    assert.deepStrictEqual(validateConfig({ ...VALID, targets: { web: { type: 'web', meta: { index: false } } } }, { target: 'web' }).errors, [], 'the authored site default carries no retired key');

    // Resolved shape: a target's keys land at the top level, which is where the
    // web schema rule reads them.
    assert.deepStrictEqual(validateConfig({ ...VALID, meta: { index: false } }, { target: 'web' }).errors, [], 'the resolved site default validates clean');

    const bad = validateConfig({ ...VALID, meta: { index: 'false' } }, { target: 'web' });
    assert.ok(bad.errors.some((e) => e.includes('meta.index') && e.includes('boolean')), `a non-boolean must bounce: ${bad.errors.join(' | ')}`);
  });

  // ─── one repo block, one hosting key ───────────────────────────────
  // `repo: { provider, owner }` is the whole declaration, and the owner holds
  // every repo the brand's names derive under. A block with no owner would let
  // every derivation answer null and every reader skip in its own quiet way.
  test('the repo block is provider + owner, and the owner is required when the block is there', () => {
    assert.deepStrictEqual(validateConfig({ ...VALID, repo: { owner: 'Acme-Org' } }).errors, []);
    assert.deepStrictEqual(validateConfig({ ...VALID, repo: { provider: 'github', owner: 'Acme' } }).errors, []);

    const { errors } = validateConfig({ ...VALID, repo: { provider: 'github' } });
    assert.ok(errors.some((e) => e.includes('config.repo.owner is required when the repo block is present')), `an owner-less block must bounce: ${errors.join(' | ')}`);

    assert.ok(validateConfig({ ...VALID, repo: { owner: '   ' } }).errors
        .some((e) => e.includes('config.repo.owner is required')), 'whitespace is not an owner');
  });

  // The retired key is no alias: the strict schema refuses it and points at the
  // one code that converts it.
  test('repo.org is refused, naming the path and npx omega migrate', () => {
    const { errors } = validateConfig({ ...VALID, repo: { provider: 'github', org: 'Acme' } });

    assert.ok(errors.some((e) => e.startsWith('config.repo.org ') && e.includes('npx omega migrate')), `repo.org must fail the load: ${errors.join(' | ')}`);
  });

  test('repo.provider names a host OMEGA builds for', () => {
    const { errors } = validateConfig({ ...VALID, repo: { provider: 'gitlab', owner: 'Acme-Org' } });

    assert.ok(errors.some((e) => e.includes('config.repo.provider "gitlab" is not a host OMEGA builds for')
        && e.includes('github')), `an unbuilt provider must bounce and name the table: ${errors.join(' | ')}`);
  });

  // Only a web target has a built site to serve, so `hosting` anywhere else is a
  // statement nothing reads: the deploy would publish nothing and the manage walk
  // would create no repo for it.
  test('hosting is a WEB target key, and its provider is table-checked', () => {
    assert.deepStrictEqual(validateConfig({
        ...VALID,
        repo: { owner: 'Acme-Org' },
        targets: { web: { type: 'web', hosting: { provider: 'github' } }, community: { type: 'web' } },
      }).errors, []);

    const wrongTarget = validateConfig({
      ...VALID,
      targets: { web: { type: 'web' }, desktop: { type: 'desktop', hosting: { provider: 'github' } } },
    });
    assert.ok(wrongTarget.errors.some((e) => e.includes('config.targets.desktop.hosting is a web-target key')), `hosting on a non-web target must bounce: ${wrongTarget.errors.join(' | ')}`);

    const wrongProvider = validateConfig({
      ...VALID,
      targets: { web: { type: 'web', hosting: { provider: 'vercel' } } },
    });
    assert.ok(wrongProvider.errors.some((e) => e.includes('config.targets.web.hosting.provider "vercel" is not a host OMEGA builds for')), `an unbuilt hosting provider must bounce: ${wrongProvider.errors.join(' | ')}`);
  });

  // `releases: {}` is the presence switch for the site's download links, and it
  // takes no owner/repo override.
  test('a bare releases block still validates, with no repo to name', () => {
    assert.deepStrictEqual(validateConfig({
        ...VALID,
        repo: { owner: 'Acme-Org' },
        targets: { web: { type: 'web' }, desktop: { type: 'desktop', releases: {} } },
      }).errors, []);
  });

  test('the new homes themselves validate clean — the provider keeps its own name one level down', () => {
    const config = {
      ...VALID,
      forms: { providers: { slapform: { formId: 'abc' } } },
      inbound: {
        chat: { providers: { chatsy: { agentId: 'abc', settings: {} } } },
        email: { providers: { replyify: { agentId: 'abc' } } },
      },
      edge: { providers: { cloudflare: { zone: 'zone-id' } } },
      captcha: { providers: { recaptcha: { siteKey: 'key' } } },
      search: { providers: { searchConsole: { submitSitemap: false } } },
      repo: { owner: 'Acme-Org' },
      cloud: { provider: 'firebase', config: { projectId: 'acme' }, organizationId: false, billingAccount: false },
      advertising: { providers: { adsense: { client: 'ca-pub-1', displaySlot: '1' } } },
    };

    assert.deepStrictEqual(validateConfig(config).errors, []);
  });

  // ─── runSchema: conditional required ───
  test('required-as-function receives the full config', () => {
    const schema = [{
      path: 'analytics.providers.google.id',
      type: 'string',
      required: (config) => config.analytics && config.analytics.enabled === true,
    }];

    assert.deepStrictEqual(runSchema({ analytics: { enabled: false } }, schema), []);
    assert.strictEqual(runSchema({ analytics: { enabled: true } }, schema).length, 1);
  });

  test('integer type + min bound: only whole numbers at or above the bound pass', () => {
    const schema = [{ path: 'limits.perDay', type: 'integer', min: 1 }];

    assert.deepStrictEqual(runSchema({ limits: { perDay: 1 } }, schema), []);
    assert.deepStrictEqual(runSchema({ limits: { perDay: 99 } }, schema), []);
    assert.strictEqual(runSchema({ limits: { perDay: 1.5 } }, schema).length, 1);
    assert.match(runSchema({ limits: { perDay: 0 } }, schema)[0], /limits\.perDay 0 is below the minimum 1/);
  });

  test('a throwing required() rule surfaces as a named error, never silent-optional', () => {
    const schema = [{
      path: 'brand.name',
      type: 'string',
      required: () => { throw new Error('broken rule'); },
    }];

    const errors = runSchema({}, schema);
    assert.strictEqual(errors.length, 1);
    assert.match(errors[0], /brand\.name required\(\) threw: broken rule/);
  });

  // ─── formatErrors ───
  test('formatErrors renders a numbered block; empty list renders empty', () => {
    assert.strictEqual(formatErrors([]), '');
    assert.strictEqual(formatErrors(['a', 'b']), '  1. a\n  2. b');
  });

  test('assertValidConfig throws one text that names the file and each path; an empty list passes', () => {
    const { errors } = validateConfig({ ...VALID, bogus: 1, brand: { ...VALID.brand, nope: true } });

    assert.throws(() => assertValidConfig(errors), ({ message }) => {
      const [head, ...lines] = message.split('\n');
      assert.strictEqual(head, 'config/omega.json5 is invalid:');
      assert.strictEqual(lines.length, 2, message);
      for (const path of ['config.bogus', 'config.brand.nope']) {
        assert.ok(lines.some((line) => /^ {2}[12]\. /.test(line) && line.includes(path)), `${path} has a line of its own: ${message}`);
      }
      return true;
    });
    assert.doesNotThrow(() => assertValidConfig([]));
  });

  // brand.color is documented (packages/web/README.md) and consumed by
  // the engine (head.html builds the --omega-accent ramps from it), so the
  // schema owes it a shape: the ramp composer reads a hex string.
  test('brand.color is optional, hex-validated when present', () => {
    assert.deepStrictEqual(validateConfig({ ...VALID, brand: { ...VALID.brand, color: '#4F46E5' } }).errors, [], 'a 6-digit hex passes');
    assert.deepStrictEqual(validateConfig({ ...VALID, brand: { ...VALID.brand, color: '#f0a' } }).errors, [], 'the 3-digit form passes');
    assert.deepStrictEqual(validateConfig(VALID).errors, [], 'absence stays valid');

    const junk = validateConfig({ ...VALID, brand: { ...VALID.brand, color: 'indigo' } });
    assert.ok(junk.errors.some((e) => e.includes('config.brand.color') && e.includes('does not match')), `a non-hex color fails loudly: ${junk.errors.join(' | ')}`);

    const typed = validateConfig({ ...VALID, brand: { ...VALID.brand, color: 0x4F46E5 } });
    assert.ok(typed.errors.some((e) => e.includes('config.brand.color has wrong type')), 'a number is not a color');
  });

  // the purge pass now READS targets.web.purgecss.safelist
  // (packages/web/src/assets.js mergeSafelist), so the schema owes it a shape:
  // the object form's lanes and the array shorthand PurgeCSS itself accepts.
  test('targets.web.purgecss.safelist is declared — both accepted shapes pass, a mistyped one is loud', () => {
    const lanes = validateConfig({
      ...VALID,
      purgecss: { safelist: { standard: ['collapse'], deep: ['^tooltip'], greedy: ['^brand-'], keyframes: ['^fade'] } },
    }, { target: 'web' });
    assert.deepStrictEqual(lanes.errors, [], 'every lane takes an array of string patterns');

    // PurgeCSS's own shorthand: a bare array IS the standard lane.
    assert.deepStrictEqual(validateConfig({ ...VALID, purgecss: { safelist: ['collapse'] } }, { target: 'web' }).errors, [], 'the array shorthand passes');
    assert.deepStrictEqual(validateConfig(VALID, { target: 'web' }).errors, [], 'absence stays valid');

    // A bare string is a typo that would purge a brand's classes silently.
    const bare = validateConfig({ ...VALID, purgecss: { safelist: 'brand-' } }, { target: 'web' });
    assert.ok(bare.errors.some((e) => e.includes('config.purgecss.safelist has wrong type')), `a bare string is not a safelist: ${bare.errors.join(' | ')}`);

    const lane = validateConfig({ ...VALID, purgecss: { safelist: { greedy: '^brand-' } } }, { target: 'web' });
    assert.ok(lane.errors.some((e) => e.includes('config.purgecss.safelist.greedy has wrong type')), `a lane takes an array, not one pattern: ${lane.errors.join(' | ')}`);

    const section = validateConfig({ ...VALID, purgecss: ['collapse'] }, { target: 'web' });
    assert.ok(section.errors.some((e) => e.includes('config.purgecss has wrong type')), 'the section itself is an object');
  });

  // ─── targets.backend.projectType ───
  test('targets.backend.projectType takes firebase or custom, and nothing else', () => {
    assert.deepStrictEqual(validateConfig({ ...VALID, projectType: 'firebase' }, { target: 'backend' }).errors, []);
    assert.deepStrictEqual(validateConfig({ ...VALID, projectType: 'custom' }, { target: 'backend' }).errors, []);
    assert.deepStrictEqual(validateConfig(VALID, { target: 'backend' }).errors, [], 'absence is the firebase default');

    const wrong = validateConfig({ ...VALID, projectType: 'render' }, { target: 'backend' });
    assert.ok(wrong.errors.some((e) => e.includes('config.projectType') && e.includes('custom')), `an unknown project type must be loud and name the options: ${wrong.errors.join(' | ')}`);
  });

  test('an undeclared leaf is an error naming the path and omega migrate', () => {
    const { warnings, errors } = validateConfig({ ...VALID, brand: { ...VALID.brand, nickname: 'sandy' } });

    assert.deepStrictEqual(errors, [`config.brand.nickname ${UNDECLARED}`]);
    assert.deepStrictEqual(warnings, [], 'never a warning: the load fails');
  });

  test('one error line per undeclared path, so a brand sees each key', () => {
    const { errors } = validateConfig({ ...VALID, brand: { ...VALID.brand, nickname: 'sandy' }, extras: { a: 1, b: [2] } });

    assert.deepStrictEqual(errors, [
      `config.brand.nickname ${UNDECLARED}`,
      `config.extras.a ${UNDECLARED}`,
      `config.extras.b ${UNDECLARED}`,
    ]);
  });

  test('a retired name fails exactly like any unknown key, with no special message', () => {
    const { errors } = validateConfig({ ...VALID, slapform: { endpoint: 'https://slapform.test/f/abc' }, translation: { exclude: ['docs'] } });

    assert.deepStrictEqual(errors, [
      `config.slapform.endpoint ${UNDECLARED}`,
      `config.translation.exclude ${UNDECLARED}`,
    ]);
  });

  test('a retired key inside a target entry fails its PER-TARGET load, hoisted to the top level', () => {
    const config = { ...VALID, targets: { web: { type: 'web', download: { mac: 'https://acme.test/mac.dmg' } } } };

    // The whole-file walk leaves the targets namespace to the targets check…
    assert.deepStrictEqual(validateConfig(config).errors, []);

    // …and the target's own load sees the key where its framework would read it
    const { errors } = validateConfig({ ...VALID, download: { mac: 'https://acme.test/mac.dmg' } }, { target: 'web' });
    assert.deepStrictEqual(errors, [`config.download.mac ${UNDECLARED}`]);
  });

  test('a fully declared config fails nothing', () => {
    const declared = {
      ...VALID,
      theme: { id: 'classy', appearance: 'system' },
      captcha: { providers: { recaptcha: { siteKey: '6Lc-key', domainsConfirmed: ['brand.test'] } } },
      certificates: { enabled: true, providers: { apple: { bundleIdPrefix: 'com.acme' } } },
      domain: { providers: { namecheap: {} } },
      advertising: { fallback: 'inhouse', tags: ['news'] },
    };

    assert.deepStrictEqual(validateConfig(declared), { errors: [], warnings: [] });
  });

  test('a declared object/array rule keeps its subtree open', () => {
    // brand.address is the brand's own postal shape, connections an open
    // provider map, and an empty section a schema declares BELOW is no leaf.
    const { errors } = validateConfig({
      ...VALID,
      brand: { ...VALID.brand, address: { line1: '1 Main St', city: 'Springfield' } },
      connections: { acme: { enabled: true, scope: ['read'] } },
      certificates: {},
    });

    assert.deepStrictEqual(errors, []);
  });

  test('the whole-file walk leaves a target entry\'s own keys to the targets check', () => {
    const { errors } = validateConfig({
      ...VALID,
      targets: { web: { type: 'web', whateverThePageWants: true }, api: { type: 'custom', port: 8080 } },
    });

    assert.deepStrictEqual(errors, [], 'targets.<name>.* is judged by that target\'s own load, and a custom target\'s keys are its own');
  });

  // The documented desktop escape hatches: build-config and the runtime read
  // each one off the resolved desktop config, so strictness must keep them open.
  test('the desktop escape hatches pass a desktop load: electronBuilder, windows, cdp, fileAssociations, protocols', () => {
    const config = {
      ...VALID,
      electronBuilder: { mac: { hardenedRuntime: true }, extraResources: ['assets/**'] },
      windows: { main: { width: 1200, titleBarOverlay: { color: '#000' } } },
      cdp: { readySignal: 'overlay' },
      fileAssociations: [{ ext: 'acme', name: 'Acme File' }],
      protocols: [{ name: 'Acme', schemes: ['acme'] }],
    };

    assert.deepStrictEqual(validateConfig(config, { target: 'desktop' }).errors, []);

    const wrong = validateConfig({ ...VALID, electronBuilder: 'yes', fileAssociations: { ext: 'acme' } }, { target: 'desktop' }).errors;
    assert.ok(wrong.some((e) => e.includes('config.electronBuilder has wrong type')), wrong.join(' | '));
    assert.ok(wrong.some((e) => e.includes('config.fileAssociations has wrong type')), wrong.join(' | '));
  });

  // The desktop app reads the link types of every entry as it starts.
  test('a `protocols` entry with no `schemes` is refused, naming both keys', () => {
    const { errors } = validateConfig({ ...VALID, protocols: [{ name: 'Acme', schemes: ['acme'] }, { name: 'Acme Files' }] }, { target: 'desktop' });

    assert.strictEqual(errors.length, 1, errors.join(' | '));
    assert.match(errors[0], /^config\.protocols\b.*\bschemes\b/);
  });

  // The manager's own switches and engine data: documented, brand-overridable,
  // and written back by its services, so each one owes a rule.
  test('the manager-read keys pass: the brand switch, the service switches, stripe and GA4 engine data', () => {
    const config = {
      ...VALID,
      enabled: false,
      server: { enabled: false },
      assets: { enabled: false },
      payment: {
        enabled: false,
        providers: { stripe: { updateAccountInfo: false, radar: [{ action: 'block', predicate: ':risk_level: = \'highest\'' }], radarConfirmed: true, disputesConfirmed: true } },
      },
      analytics: { providers: { google: { timeZone: 'America/Los_Angeles', currency: 'USD', enhancedMeasurement: { scrollsEnabled: false } } } },
    };

    assert.deepStrictEqual(validateConfig(config).errors, []);
    assert.deepStrictEqual(validateConfig({ ...VALID, server: false, assets: false }).errors, [], 'the section-level off switch too');
  });

  // Keys the framework writes onto a RESOLVED config, never a brand: the company
  // the loader fills and the build facts a surface bakes. A decorated config
  // re-validated at boot (the desktop main process) must pass.
  test('the loader-filled company and the baked build facts pass a DECORATED re-validation', () => {
    const resolved = {
      ...VALID,
      company: { id: null, name: 'Sandbox Brand', url: 'https://sandbox.test', images: {}, cloud: { config: { apiKey: 'sandbox-web-key', projectId: 'sandbox-prod' } }, credit: false, webhooks: true },
      runtime: 'electron',
      environment: 'production',
      version: '1.2.3',
      buildTime: 1700000000000,
      target: 'desktop',
      url: 'https://sandbox.test',
      dev: null,
    };

    assert.deepStrictEqual(validateConfig(resolved, { target: 'desktop', decorated: true }).errors, []);

    // An authored load declares no build fact: a brand typing one is refused
    const authored = validateConfig(resolved, { target: 'desktop' }).errors.map((e) => e.split(' ')[0]);
    assert.deepStrictEqual(authored, ['config.runtime', 'config.environment', 'config.version', 'config.buildTime', 'config.target', 'config.dev']);
  });

  test('a typo under a web dev key fails by default: `dev` is no open build fact on an authored load', () => {
    const { errors } = validateConfig({ ...VALID, dev: { limitCollectionz: 5 } }, { target: 'web' });

    assert.deepStrictEqual(errors, [`config.dev.limitCollectionz ${UNDECLARED}`]);
  });

  // A section with typed keys is CLOSED: only a rule with nothing declared
  // beneath it (or `open: true`) opens its subtree.
  test('a retired path or a typo inside a container section fails the load', () => {
    const cases = [
      [{ devlog: { enabeld: true } }, undefined, 'devlog.enabeld'],
      [{ devlog: { enabled: true, lookbackDays: 3 } }, undefined, 'devlog.lookbackDays'],
      [{ marketing: { campaigns: { provider: 'sendgrid' } } }, undefined, 'marketing.campaigns.provider'],
      [{ blog: { provider: 'ghostii' } }, undefined, 'blog.provider'],
      [{ seo: { index: false } }, undefined, 'seo.index'],
      [{ repo: { owner: 'Acme-Org', providers: { github: { org: 'Acme-Org' } } } }, undefined, 'repo.providers.github.org'],
      [{ meta: { title: 'Site' } }, 'web', 'meta.title'],
      [{ platforms: { win: { arch: ['x64'] } } }, 'desktop', 'platforms.win.arch'],
      [{ platforms: { linux: { snap: { enabled: true } } } }, 'desktop', 'platforms.linux.snap.enabled'],
      [{ releases: { owner: 'Acme-Org', repo: 'acme-bins' } }, 'desktop', 'releases.owner'],
    ];

    for (const [config, target, path] of cases) {
      const { errors } = validateConfig({ ...VALID, ...config }, { target });
      assert.ok(errors.includes(`config.${path} ${UNDECLARED}`), `${path} must fail: ${errors.join(' | ')}`);
    }

    // The open bags stay open: the client settings bag and the cloudflare engine data
    assert.deepStrictEqual(validateConfig({ ...VALID, client: { auth: { enabled: true } }, edge: { providers: { cloudflare: { settings: { ssl: 'full' } } } } }).errors, []);
  });

  test('an seo content item carrying org fails the load, naming the item by its position', () => {
    const { errors } = loadStaged(`{
  brand: { id: 'fixture-brand', name: 'Fixture Brand' },
  seo: { github: { content: [{ name: 'fixture-tool', org: 'Acme-Org' }] } },
}
`);

    assert.deepStrictEqual(errors, [`config.seo.github.content[0].org ${UNDECLARED}`]);
  });

  test('an seo content item carrying only declared keys loads', () => {
    const { errors } = loadStaged(`{
  brand: { id: 'fixture-brand', name: 'Fixture Brand' },
  seo: { github: { content: [{ name: 'fixture-tool', owner: 'Acme-Org', title: 'Fixture Tool', description: 'automates fixture things' }] } },
}
`);

    assert.deepStrictEqual(errors, []);
  });

  test('a list with no keys declared below it stays one value: nothing inside a Stripe radar rule is judged', () => {
    const { errors } = validateConfig({ ...VALID, payment: { providers: { stripe: { radar: [{ madeUpKey: { deep: true } }] } } } });

    assert.deepStrictEqual(errors, []);
  });

  test('every key the seo repo op and its templates read off an item has a schema rule', () => {
    const { SHARED_SCHEMA } = require('../../src/schema.js');
    const paths = SHARED_SCHEMA.map((rule) => rule.path);
    const read = ['name', 'owner', 'template', 'title', 'description', 'topics', 'features', 'cta', 'custom', 'author'];

    assert.ok(paths.includes('seo.github.content'), 'the list itself owes a rule');
    for (const key of read) {
      assert.ok(paths.includes(`seo.github.content.${key}`), `seo.github.content.${key} owes a rule`);
    }
  });

  // The drift guard: a framework's ANNOTATED DEFAULT is the checklist of what
  // its runtime reads, so it must declare itself completely.
  test('the desktop annotated default carries no undeclared paths', () => {
    const path = require('node:path');
    const { loadConfig } = require('../../src/load.js');

    const defaults = path.join(__dirname, '..', '..', '..', 'desktop', 'src', 'defaults');
    const { errors, warnings } = loadConfig(defaults, 'desktop');

    assert.deepStrictEqual(errors, [], errors.join(' | '));
    assert.deepStrictEqual(warnings, [], warnings.join(' | '));
  });

  // Every in-repo brand loads clean, whole-file AND through each target's own
  // load, which hoists targets.<name>.* to the top level where strictness sees it.
  test('the in-repo brands load with zero errors, whole-file and per target', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const { loadConfig } = require('../../src/load.js');

    for (const brand of ['naked-brand', 'sandbox-brand', 'playground-omega', 'newsflash-brand']) {
      const root = path.join(__dirname, '..', '..', '..', '..', 'brands', brand);
      const whole = loadConfig(root);
      assert.deepStrictEqual(whole.errors, [], `${brand}: ${whole.errors.join(' | ')}`);

      for (const [name, entry] of Object.entries(whole.config.targets || {})) {
        if (!TARGETS.includes(entry.type) || entry.type === 'mobile') continue;

        const dir = fs.existsSync(path.join(root, 'targets', name)) ? path.join(root, 'targets', name) : root;
        const { errors } = loadConfig(dir, entry.type);
        assert.deepStrictEqual(errors, [], `${brand} targets.${name}: ${errors.join(' | ')}`);
      }
    }
  });

  // The ONE authored-file walk the migrate pass and the web converter share
  test('undeclaredAuthoredPaths: the whole file, then each framework target as its own load sees it', () => {
    const { undeclaredAuthoredPaths } = require('../../src/index.js');
    const file = {
      ...VALID,
      bogus: 1,
      targets: { web: { type: 'web', meta: { index: false }, nope: true }, api: { type: 'custom', port: 8080 }, odd: { type: 'website', x: 1 } },
    };

    assert.deepStrictEqual(undeclaredAuthoredPaths(file), ['bogus', 'targets.web.nope']);

    // A target's own file: its top level is that target's layer
    assert.deepStrictEqual(undeclaredAuthoredPaths({ meta: { index: false }, nope: true }, { target: 'web' }), ['nope']);
    assert.deepStrictEqual(undeclaredAuthoredPaths({ meta: { index: false } }), ['meta.index']);
  });
});
