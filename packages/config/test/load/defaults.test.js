/**
 * Schema-derived defaults:
 * the schema is the ONE home of every config default, the merge chain's lowest
 * layer derives from it, and `defaultsOver()` names each line of a brand file
 * that holds one of them over its company's answer.
 */
const assert = require('node:assert/strict');
const { describe, test, writeTree } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const {
  schemaDefaults, defaultsOver, planMerge, setAtPath, loadConfig, validateConfig,
} = require('../../src/index.js');
const { SHARED_SCHEMA, TARGET_SCHEMAS } = require('../../src/schema.js');
const { marketingOn } = require('../../src/env-when.js');
const { onUnlessOff } = require('../../src/switches.js');
const { loadUnderCompany } = require('../lib/_under-company.js');

/** A brand fixture holding only <contents> as its config/omega.json5. */
const makeBrand = (name, contents) => writeTree({ 'config/omega.json5': contents }, `omega-config-${name}-`);

/** The web config of a brand, its website and its company, each saying what is given here of the sign-in providers, or nothing. */
function signInConfig({ brand, company, web } = {}) {
  const providers = (said) => (said === undefined ? {} : { auth: { providers: said } });

  return loadUnderCompany({ brand: providers(brand), company: providers(company), web: providers(web) });
}

// ─── connections: the packaged card table ───

// The provider files @omega.js/backend ships: config is vendored into surfaces
// that never install the backend, so the card table cannot be read from them
// at load time, and this read is what keeps the two sides in step.
const PACKAGED_PROVIDERS_DIR = path.join(__dirname, '..', '..', '..', 'backend', 'src', 'omega', 'routes', 'user', 'connections', 'providers');

describe('defaults', () => {
  // ─── schemaDefaults ───
  test('schemaDefaults: every schema `default:` lands at its own dot-path', () => {
    const defaults = schemaDefaults();

    assert.strictEqual(defaults.marketing.campaigns.enabled, true);
    assert.deepStrictEqual(defaults.search.providers.searchConsole.sitemapPaths, ['/sitemap.xml']);

    // The `repo` block carries none: its PRESENCE enables the repo
    // service, so a defaulted provider would say a brand hosts its source
    // somewhere when it declared nothing at all.
    assert.strictEqual(defaults.repo, undefined);
  });

  test('a brand that writes nothing has both mailing lists and the cart reminders on, and what omega sends by itself and the clean-up of contacts off', () => {
    const { marketing: { campaigns, newsletter, prune }, payment } = loadUnderCompany();

    assert.deepStrictEqual({
      campaigns: campaigns.enabled,
      newsletter: newsletter.enabled,
      cartReminders: payment.cartReminders?.enabled,
      sales: campaigns.recurring?.enabled,
      weekly: newsletter.recurring?.enabled,
      prune: prune.enabled,
    }, { campaigns: true, newsletter: true, cartReminders: true, sales: false, weekly: false, prune: false });
  });

  for (const [list, other] of [['campaigns', 'newsletter'], ['newsletter', 'campaigns']]) {
    test(`marketing.${list}.recurring.enabled: a \`true\` of the brand or of its company alone turns that one on, and the brand's own answer wins over its company's`, () => {
      const recurring = (section) => ({ marketing: { [list]: { recurring: section } } });
      const on = (written) => {
        const config = loadUnderCompany(written);

        return { [list]: marketingOn(`${list}.recurring`)(config), [other]: marketingOn(`${other}.recurring`)(config) };
      };

      assert.deepStrictEqual(on({ brand: recurring({ enabled: true }) }), { [list]: true, [other]: false }, 'the brand\'s');
      assert.deepStrictEqual(on({ company: recurring({ enabled: true }) }), { [list]: true, [other]: false }, 'its company\'s');

      for (const own of [{ enabled: false }, { enabled: null }, false, null]) {
        assert.deepStrictEqual(on({ brand: recurring(own), company: recurring({ enabled: true }) }), { [list]: false, [other]: false }, `the brand's ${JSON.stringify(own)} over its company's true`);
      }
    });
  }

  test('schemaDefaults: owner-only decisions and provisioned ids carry NO default', () => {
    // Nothing here has a sane framework answer: secrets live in .env, ids are
    // written back by the services, tri-states mean "ask".
    const undefaulted = [
      'brand.id',
      'cloud.config.projectId',
      'cloud.billingAccount',
      'cloud.organizationId',
      'marketing.campaigns.providers.sendgrid.listId',
      'marketing.newsletter.providers.beehiiv.publicationId',
      'payment.providers.stripe.publishableKey',
      'monitoring.providers.sentry.dsn',
      'inbound.chat.providers.chatsy.agentId',
      'forms.providers.slapform.formId',
    ];

    for (const dotted of undefaulted) {
      const rule = SHARED_SCHEMA.find((entry) => entry.path === dotted);
      assert.ok(rule, `missing schema entry ${dotted}`);
      assert.ok(!Object.prototype.hasOwnProperty.call(rule, 'default'), `${dotted} must not carry a default`);
    }
  });

  test('schemaDefaults: each call returns its own copy — a caller cannot mutate the schema', () => {
    const first = schemaDefaults();
    first.marketing.campaigns.enabled = false;
    first.search.providers.searchConsole.sitemapPaths.push('/sitemap-2.xml');

    const second = schemaDefaults();
    assert.strictEqual(second.marketing.campaigns.enabled, true);
    assert.deepStrictEqual(second.search.providers.searchConsole.sitemapPaths, ['/sitemap.xml']);
  });

  test('schemaDefaults: every default satisfies its own rule (the schema validates itself)', () => {
    const config = { ...schemaDefaults(), brand: { id: 'mini', name: 'MiniCo' } };

    assert.deepStrictEqual(config.theme, { id: 'classy', appearance: 'system' }, 'the look of a brand that names none');
    assert.deepStrictEqual(validateConfig(config).errors, []);
  });

  test('schemaDefaults: a target overlays its OWN refinements on the shared set', () => {
    assert.strictEqual(schemaDefaults('web').marketing.campaigns.enabled, true, 'the shared set always applies');

    // Each target's own defaults, never another target's: the rules overlay the
    // same top-level namespace, so `categories` is the extension's answer and a
    // web resolve must not carry it.
    for (const [target, rules] of Object.entries(TARGET_SCHEMAS)) {
      const defaults = schemaDefaults(target);

      for (const rule of rules.filter((entry) => Object.prototype.hasOwnProperty.call(entry, 'default'))) {
        assert.deepStrictEqual(rule.path.split('.').reduce((node, key) => (node == null ? undefined : node[key]), defaults), rule.default, `targets.${target}.${rule.path} default did not land`);
      }
    }

    assert.strictEqual(schemaDefaults('web').categories, undefined, "a target never inherits a sibling's refinements");
    assert.deepStrictEqual(schemaDefaults('extension').categories, ['alerts-updates'], 'the AMO default a first Firefox publish lists under');
  });

  // ─── The merge chain's lowest layer ───
  test('loadConfig: schema defaults are the LOWEST layer, so a brand value beats them', () => {
    const root = makeBrand('defaults-lowest', `{
  brand: { id: 'mini', name: 'MiniCo' },
  marketing: { prune: { enabled: true } },
  targets: { web: { type: 'web' } },
}
`);

    const { config } = loadConfig(root, 'web');

    assert.strictEqual(config.marketing.prune.enabled, true, 'the brand file wins');
    assert.strictEqual(config.marketing.campaigns.enabled, true, 'the untouched default still lands');
    assert.strictEqual(config.repo, undefined, 'a brand that declares no repo block resolves none');
  });

  test('loadConfig: framework defaults still layer ON TOP of the schema defaults', () => {
    const root = makeBrand('defaults-framework', `{
  brand: { id: 'mini', name: 'MiniCo' },
  targets: { web: { type: 'web' } },
}
`);

    const { config } = loadConfig(root, 'web', { defaults: { marketing: { campaigns: { enabled: false } } } });

    assert.strictEqual(config.marketing.campaigns.enabled, false, 'a genuine framework difference overrides the schema default');
  });

  // ─── translation.include ───
  // The route list is an INCLUDE list of globs, its framework answer in the
  // DEFAULTS layer. A brand list REPLACES it: arrays replace at every level of
  // the merge chain (src/merge.js), so no brand ever inherits half of it.
  test('`translation.include` defaults to everything but the blog, in the defaults layer', () => {
    assert.deepStrictEqual(schemaDefaults().translation.include, ['**', '!blog/**']);
    assert.deepStrictEqual(schemaDefaults('web').translation.include, ['**', '!blog/**']);
  });

  test('a brand include list REPLACES the default rather than merging with it', () => {
    const root = makeBrand('translation-include', `{
  brand: { id: 'mini', name: 'MiniCo' },
  translation: { languages: ['es'], include: ['docs/**'] },
  targets: { web: { type: 'web' } },
}
`);

    const { config } = loadConfig(root, 'web');

    assert.deepStrictEqual(config.translation.include, ['docs/**'], 'the brand list wins whole');
  });

  // ─── defaultsOver: a default the brand's file holds over its company's answer ───
  test('defaultsOver: each path where the brand holds the default and the company another value, a list and a section turned off included', () => {
    const brand = {
      brand: { id: 'mini', name: 'MiniCo' },
      payment: { enabled: true, currency: 'USD' },
      marketing: { campaigns: { enabled: true } },
      // Some of the section's defaults, as a file from before the others has it
      forms: { providers: { slapform: { enabled: true, updateFormInfo: true } } },
      search: { providers: { searchConsole: { sitemapPaths: ['/sitemap.xml'] } } },
      targets: { web: { type: 'web' } },
    };
    const company = {
      payment: { currency: 'EUR' },
      marketing: { campaigns: false },
      forms: { providers: { slapform: false } },
      search: { providers: { searchConsole: { sitemapPaths: ['/pages.xml'] } } },
    };

    const byPath = Object.fromEntries(defaultsOver(brand, company).map(({ path: dotted, ...values }) => [dotted, values]));

    assert.deepStrictEqual(byPath, {
      'payment.currency': { value: 'USD', company: 'EUR' },
      'marketing.campaigns': { value: { enabled: true }, company: false },
      'forms.providers.slapform': { value: { enabled: true, updateFormInfo: true }, company: false },
      'search.providers.searchConsole.sitemapPaths': { value: ['/sitemap.xml'], company: ['/pages.xml'] },
    });
  });

  test('defaultsOver: a line the company agrees with, a line that is no default and a line of the brand\'s own are never named', () => {
    const pairs = [
      ['the default, which the company says too', { payment: { currency: 'USD' } }, { payment: { currency: 'USD' } }],
      ['no default', { payment: { currency: 'GBP' } }, { payment: { currency: 'EUR' } }],
      ['a section holding an id of the brand\'s', { marketing: { campaigns: { enabled: true, providers: { sendgrid: { listId: 'lst-1' } } } } }, { marketing: { campaigns: false } }],
      ['the Apple name prefix', { certificates: { providers: { apple: { bundleIdPrefix: 'com.mini' } } } }, { certificates: { providers: { apple: { bundleIdPrefix: 'com.acme' } } } }],
    ];

    for (const [what, brand, company] of pairs) {
      assert.deepStrictEqual(defaultsOver({ brand: { id: 'mini', name: 'MiniCo' }, ...brand }, company), [], what);
    }
  });

  test('defaultsOver: a company\'s target entry is read against the brand\'s entry of that name and its shared keys', () => {
    // The brand's entry alone says which framework `docs` runs, so which defaults it has
    const brand = {
      brand: { id: 'mini', name: 'MiniCo' },
      payment: { currency: 'USD' },
      targets: { web: { type: 'web', meta: { index: true } }, docs: { type: 'web', meta: { index: true } } },
    };
    const over = (company) => defaultsOver(brand, company);

    assert.deepStrictEqual(over({ targets: { web: { meta: { index: false } } } }), [{ path: 'targets.web.meta.index', value: true, company: false }]);
    assert.deepStrictEqual(over({ targets: { docs: { meta: { index: false } } } }), [{ path: 'targets.docs.meta.index', value: true, company: false }]);
    assert.deepStrictEqual(over({ targets: { web: { payment: { currency: 'EUR' } } } }), [{ path: 'payment.currency', value: 'USD', company: 'EUR' }], 'the line to delete is the brand\'s shared one');
    assert.deepStrictEqual(over({ targets: { extension: { payment: { currency: 'EUR' } } } }), [], 'an entry for a target the brand lacks reaches nobody');
  });

  test('defaultsOver: a brand\'s default percent empties its company\'s flat save offer, so it is named with what the company offers, and hides nothing of a target with an offer of its own', () => {
    const offer = (winback) => ({ payment: { winback } });
    const flat = offer({ unitAmount: 1000 });
    const brand = (web) => ({ brand: { id: 'mini', name: 'MiniCo' }, ...offer({ enabled: true, percent: 50 }), targets: { web: { type: 'web', ...web } } });
    const hiding = [{ path: 'payment.winback.percent', value: 50, company: { unitAmount: 1000 } }];

    assert.deepStrictEqual(defaultsOver(brand(), flat), hiding);
    assert.deepStrictEqual(defaultsOver(brand(), { targets: { web: flat } }), hiding);
    assert.deepStrictEqual(defaultsOver(brand(offer({ unitAmount: 500 })), { targets: { web: flat } }), []);
    assert.deepStrictEqual(defaultsOver({ ...brand(), ...offer({ percent: 40 }) }, flat), [], 'no default of omega\'s');
  });

  test('the connections defaults carry a card for each packaged provider', () => {
    const connections = schemaDefaults().connections;
    const packaged = fs.readdirSync(PACKAGED_PROVIDERS_DIR)
      .filter((file) => file.endsWith('.js'))
      .map((file) => path.basename(file, '.js'));

    assert.ok(packaged.length > 0, `the provider files are where this test reads them: ${PACKAGED_PROVIDERS_DIR}`);
    assert.deepStrictEqual(Object.keys(connections).sort(), packaged.sort(), 'one card per provider file @omega.js/backend ships, no more and no fewer');

    for (const [provider, entry] of Object.entries(connections)) {
      assert.ok(entry.name, `${provider} names itself`);
      assert.ok(entry.description, `${provider} carries the line under its card`);
      assert.strictEqual(entry.enabled, false, `${provider} is OFF until a brand turns it on — a card with no client id could connect nothing`);
      // The logo is a mark NAME (@omega.js/web draws it inline), never a URL a CDN can drop
      assert.ok(!entry.logo.includes('/'), `${provider}'s logo is a mark name, not a path: ${entry.logo}`);
      assert.ok(!entry.logo.includes(':'), `${provider}'s logo is a mark name, not a url: ${entry.logo}`);
    }
  });

  test('the validator accepts the connections defaults, and a brand overrides them per key', () => {
    // The section is FREE-FORM (a brand ships providers the schema cannot know),
    // so the defaults have to pass the same validation a brand's own entries do
    const defaults = { ...schemaDefaults(), brand: { id: 'mini', name: 'MiniCo' } };

    assert.deepStrictEqual(validateConfig(defaults).errors, [], 'the packaged table validates');

    const root = makeBrand('connections-defaults', `{
  brand: { id: 'mini', name: 'MiniCo' },
  connections: {
    google: { enabled: true },
    twitch: { enabled: true, logo: 'https://cdn.example.com/twitch.svg' },
    'house-sso': { enabled: true, name: 'House SSO', logo: 'house' },
  },
  targets: { web: { type: 'web' } },
}
`);

    const { config } = loadConfig(root, 'web');

    assert.strictEqual(config.connections.google.enabled, true, 'the brand turns a packaged provider on');
    assert.strictEqual(config.connections.google.name, 'Google', 'and gets the packaged card with nothing else declared');
    assert.strictEqual(config.connections.google.logo, 'google', 'including the mark that ships in @omega.js/web');
    assert.ok(config.connections.google.description, 'and the line under it');

    assert.strictEqual(config.connections.twitch.logo, 'https://cdn.example.com/twitch.svg', "a brand's own logo wins, per key");
    assert.strictEqual(config.connections.twitch.name, 'Twitch', 'while the keys it did not write still come from the defaults');

    assert.strictEqual(config.connections['house-sso'].name, 'House SSO', "a brand's own provider is untouched by any of it");
    assert.strictEqual(config.connections.kick.enabled, false, 'and a packaged provider the brand never named stays off');

    assert.deepStrictEqual(validateConfig(config, { target: 'web' }).errors, [], 'the resolved web config validates');
  });

  // ─── auth.providers: who a visitor may sign in with ───
  test('auth.providers: a brand and a company that say nothing have Google on, and the other three off', () => {
    assert.deepStrictEqual(signInConfig().auth.providers, {
      google: { enabled: true, id: 'google.com', name: 'Google', logo: 'google' },
      facebook: { enabled: false, id: 'facebook.com', name: 'Facebook', logo: 'facebook' },
      twitter: { enabled: false, id: 'twitter.com', name: 'X', logo: 'x' },
      github: { enabled: false, id: 'github.com', name: 'GitHub', logo: 'github' },
    });
  });

  test('auth.providers: a company\'s `google: false` turns it off for the brand, and the brand\'s own answer over it wins', () => {
    // The one rule every reader of a default-on switch asks
    const googleOn = onUnlessOff('auth.providers.google.enabled');

    assert.strictEqual(googleOn(signInConfig({ company: { google: false } })), false, 'the company\'s answer reaches the brand');

    const onAgain = signInConfig({ company: { google: false }, brand: { google: { enabled: true } } });
    assert.deepStrictEqual(onAgain.auth.providers.google, { enabled: true, id: 'google.com', name: 'Google', logo: 'google' }, 'the brand\'s own wins, and it is whole');
  });

  test('a brand that turns a section off drops what its company said in it: a website that turns one thing on again gets that and omega\'s defaults', () => {
    const { providers } = signInConfig({
      company: { github: { enabled: true }, google: { name: 'Acme Login' } },
      brand: false,
      web: { google: { enabled: true } },
    }).auth;

    assert.deepStrictEqual(providers.google, { enabled: true, id: 'google.com', name: 'Google', logo: 'google' });
    assert.strictEqual(providers.github.enabled, false);
  });

  test('edge.providers.cloudflare.webAnalytics.enabled resolves true for a brand that names only its zone', () => {
    const root = makeBrand('web-analytics', `{
  brand: { id: 'mini', name: 'MiniCo', url: 'https://mini.test' },
  edge: { providers: { cloudflare: { zone: 'zone-1' } } },
  targets: { web: { type: 'web' } },
}
`);

    assert.strictEqual(loadConfig(root, 'web').config.edge.providers.cloudflare.webAnalytics.enabled, true);
  });

  test('planMerge: a path the present config lacks is added at its highest missing point, a differing authored value is kept', () => {
    const incoming = { brand: { id: 'sample', url: 'https://sample.test' }, socials: { twitter: 'sample' }, theme: { id: 'classy' } };
    const present = { brand: { id: 'realbrand' }, theme: 'custom', socials: { twitter: 'sample' } };

    const { added, kept } = planMerge(incoming, present);

    assert.deepStrictEqual(added, [{ path: 'brand.url', value: 'https://sample.test' }]);
    assert.deepStrictEqual(kept, [
      { path: 'brand.id', value: 'realbrand', incoming: 'sample' },
      { path: 'theme', value: 'custom', incoming: { id: 'classy' } },
    ], 'an equal value is neither added nor kept');
  });

  test('setAtPath creates intermediate objects and sets leaves', () => {
    const obj = { a: { b: 1 } };
    setAtPath(obj, 'a.c.d', 'x');
    setAtPath(obj, 'a.b', 2);
    assert.deepStrictEqual(obj, { a: { b: 2, c: { d: 'x' } } });
  });
});
