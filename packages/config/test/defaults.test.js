/**
 * Schema-derived defaults ([#478](https://github.com/Omega-JS-Stack/omega/issues/478)):
 * the schema is the ONE home of every config default, the merge chain's lowest
 * layer derives from it, and `missingDefaults()` names the blocks a brand file
 * has yet to materialize (the manage-walk heal reads exactly this list).
 *
 * Fixtures are built under packages/config/.temp/ (gitignored), matching the
 * writeback tests' convention.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const JSON5 = require('json5');

// The machine registry is per-machine state: this file's fixtures record into a temp home.
require('@omega.js/devkit/test/temp-home');

const {
  schemaDefaults, missingDefaults, defaultComments, planMerge, setAtPath, loadConfig, validateConfig, writeConfigValues,
} = require('../src/index.js');
const { SHARED_SCHEMA, TARGET_SCHEMAS } = require('../src/schema.js');

const TEMP_ROOT = path.join(__dirname, '..', '.temp');

function makeBrand(name, contents) {
  const root = path.join(TEMP_ROOT, `${name}-${process.pid}`);
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  fs.writeFileSync(path.join(root, 'config', 'omega.json5'), contents);
  return root;
}

function cleanup(t, root) {
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
}

// ─── connections: the packaged card table (#793) ───

// The provider files @omega.js/backend ships: config is vendored into surfaces
// that never install the backend, so the card table cannot be read from them
// at load time, and this read is what keeps the two sides in step.
const PACKAGED_PROVIDERS_DIR = path.join(__dirname, '..', '..', 'backend', 'src', 'omega', 'routes', 'user', 'connections', 'providers');

describe('defaults', () => {
  // ─── schemaDefaults ───
  test('schemaDefaults: every schema `default:` lands at its own dot-path', () => {
    const defaults = schemaDefaults();

    assert.strictEqual(defaults.marketing.campaigns.enabled, true);
    assert.deepStrictEqual(defaults.search.providers.searchConsole.sitemapPaths, ['/sitemap.xml']);

    // The `repo` block carries none (#883): its PRESENCE enables the repo
    // service, so a defaulted provider would say a brand hosts its source
    // somewhere when it declared nothing at all.
    assert.strictEqual(defaults.repo, undefined);
  });

  test('schemaDefaults: marketing.prune.enabled defaults TRUE (Ian 2026-08-22)', () => {
    // The #422 follow-up: pruning is ON by default, visible in config, per-brand
    // disableable — never the old opt-in silence.
    const rule = SHARED_SCHEMA.find((entry) => entry.path === 'marketing.prune.enabled');

    assert.strictEqual(rule.default, true);
    assert.strictEqual(schemaDefaults().marketing.prune.enabled, true);
  });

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
    first.marketing.prune.enabled = false;
    first.search.providers.searchConsole.sitemapPaths.push('/sitemap-2.xml');

    const second = schemaDefaults();
    assert.strictEqual(second.marketing.prune.enabled, true);
    assert.deepStrictEqual(second.search.providers.searchConsole.sitemapPaths, ['/sitemap.xml']);
  });

  test('schemaDefaults: every default satisfies its own rule (the schema validates itself)', () => {
    const config = { ...schemaDefaults(), brand: { id: 'mini', name: 'MiniCo' } };

    assert.deepStrictEqual(validateConfig(config).errors, []);
  });

  test('schemaDefaults: a target overlays its OWN refinements on the shared set', () => {
    assert.strictEqual(schemaDefaults('web').marketing.prune.enabled, true, 'the shared set always applies');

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
    assert.deepStrictEqual(schemaDefaults('extension').categories, ['alerts-updates'], 'the AMO default a first Firefox publish lists under (#884)');
  });

  // ─── The merge chain's lowest layer ───
  test('loadConfig: schema defaults are the LOWEST layer — a brand value beats them', (t) => {
    const root = makeBrand('defaults-lowest', `{
  brand: { id: 'mini', name: 'MiniCo' },
  marketing: { prune: { enabled: false } },
  targets: { web: { type: 'web' } },
}
`);
    cleanup(t, root);

    const { config } = loadConfig(root, 'web');

    assert.strictEqual(config.marketing.prune.enabled, false, 'the brand file wins');
    assert.strictEqual(config.marketing.campaigns.enabled, true, 'the untouched default still lands');
    assert.strictEqual(config.repo, undefined, 'a brand that declares no repo block resolves none (#883)');
  });

  test('loadConfig: framework defaults still layer ON TOP of the schema defaults', (t) => {
    const root = makeBrand('defaults-framework', `{
  brand: { id: 'mini', name: 'MiniCo' },
  targets: { web: { type: 'web' } },
}
`);
    cleanup(t, root);

    const { config } = loadConfig(root, 'web', { defaults: { marketing: { prune: { enabled: false } } } });

    assert.strictEqual(config.marketing.prune.enabled, false, 'a genuine framework difference overrides the schema default');
  });

  // ─── translation.include (#858) ───
  // Ian 2026-09-13: the translation route list is an INCLUDE list of globs now,
  // and its framework answer lives in the DEFAULTS layer like every other
  // default. A brand list REPLACES it: arrays replace at every level of the
  // merge chain (src/merge.js), so no brand ever inherits half of it.
  test('#858: `translation.include` defaults to everything but the blog, in the defaults layer', () => {
    assert.deepStrictEqual(schemaDefaults().translation.include, ['**', '!blog/**']);
    assert.deepStrictEqual(schemaDefaults('web').translation.include, ['**', '!blog/**']);
  });

  test('#858: the include default RESOLVES but is never materialized into a brand file', () => {
    // A framework presentation fact (#793): writing it into every brand config
    // would hand each one a copy to drift from the framework's own answer.
    const rule = SHARED_SCHEMA.find((entry) => entry.path === 'translation.include');

    assert.strictEqual(rule.materialize, false);

    const block = missingDefaults({ brand: { id: 'mini' } }).find((entry) => entry.path === 'translation');
    assert.ok(block, 'the translation block still materializes');
    assert.strictEqual(block.value.include, undefined, 'but never with the include list inside it');
  });

  test('#858: a brand include list REPLACES the default rather than merging with it', (t) => {
    const root = makeBrand('translation-include', `{
  brand: { id: 'mini', name: 'MiniCo' },
  translation: { languages: ['es'], include: ['docs/**'] },
  targets: { web: { type: 'web' } },
}
`);
    cleanup(t, root);

    const { config } = loadConfig(root, 'web');

    assert.deepStrictEqual(config.translation.include, ['docs/**'], 'the brand list wins whole');
  });

  // ─── missingDefaults (the heal list) ───
  test('missingDefaults: reports the HIGHEST missing branch, once', () => {
    const missing = missingDefaults({ brand: { id: 'mini', name: 'MiniCo' } });
    const paths = missing.map((entry) => entry.path);

    assert.ok(paths.includes('marketing'), 'the whole missing section materializes as one block');
    assert.ok(!paths.some((dotted) => dotted.startsWith('marketing.')), 'never a second edit inside the block it just added');

    const marketing = missing.find((entry) => entry.path === 'marketing');
    assert.strictEqual(marketing.value.prune.enabled, true);
  });

  test('defaultComments: every defaulted key and the containers above it are documented', () => {
    const comments = defaultComments();

    assert.match(comments['marketing.prune.enabled'], /ON by default/);
    assert.match(comments.marketing, /\S/, 'the container a materialized block lands at is documented too');
    assert.strictEqual(comments['brand.id'], undefined, 'a key with no default is never written, so it needs no comment');
  });

  test('missingDefaults: an existing block keeps its values and gains only what it lacks', () => {
    const missing = missingDefaults({
      brand: { id: 'mini', name: 'MiniCo' },
      marketing: { campaigns: { enabled: false } },
    });
    const paths = missing.map((entry) => entry.path);

    assert.ok(!paths.includes('marketing'), 'the section is present — never rewritten whole');
    assert.ok(!paths.includes('marketing.campaigns.enabled'), 'an authored value is never overwritten');
    assert.ok(paths.includes('marketing.newsletter'), 'the missing sibling block is named');
    assert.ok(paths.includes('marketing.prune'), 'the new subsystem appears on the next run');

    const prune = missing.find((entry) => entry.path === 'marketing.prune');
    assert.deepStrictEqual(prune.value, { enabled: true });
  });

  test('missingDefaults: a block the brand deliberately switched off is left alone', () => {
    // `marketing: false` is an authored value, not a hole to fill — diving into
    // it would clobber the brand's own decision.
    const paths = missingDefaults({ brand: { id: 'mini' }, marketing: false }).map((entry) => entry.path);

    assert.ok(!paths.some((dotted) => dotted.startsWith('marketing')), 'nothing is written under an authored non-object');
  });

  test('missingDefaults: a fully materialized config has nothing left to heal', () => {
    const config = { ...schemaDefaults(), brand: { id: 'mini', name: 'MiniCo' } };

    assert.deepStrictEqual(missingDefaults(config), []);
  });

  test('#793: the connections defaults carry a card for each packaged provider', () => {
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
      // The logo is a mark NAME (@omega.js/web draws it inline), never a URL: the
      // CDN files the old template rows pointed at 404
      assert.ok(!entry.logo.includes('/'), `${provider}'s logo is a mark name, not a path: ${entry.logo}`);
      assert.ok(!entry.logo.includes(':'), `${provider}'s logo is a mark name, not a url: ${entry.logo}`);
    }
  });

  test('#793: the validator accepts the connections defaults, and a brand overrides them per key', (t) => {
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
    cleanup(t, root);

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

  // ─── materialize: false — a default that resolves but is never written ───
  test('#793: a `materialize: false` default feeds resolution and is never written into a brand file', () => {
    // Framework PRESENTATION, not an owner decision: the connection cards' names,
    // logos and descriptions belong to the framework, and a copy in every brand's
    // omega.json5 is a copy that drifts. It resolves like any other default…
    assert.strictEqual(schemaDefaults().connections.google.name, 'Google');

    // …and the heal list never names it
    const paths = missingDefaults({ brand: { id: 'mini', name: 'MiniCo' } }).map((entry) => entry.path);

    assert.ok(!paths.includes('connections'), `the block is never materialized: ${paths.join(', ')}`);
    assert.ok(!paths.some((dotted) => dotted.startsWith('connections')), 'nor any key inside it');
    assert.ok(paths.includes('marketing'), 'while an ordinary defaulted block still heals');

    // A block that is never written needs no guiding comment either
    assert.strictEqual(defaultComments().connections, undefined, 'and it carries no materialization comment');

    const rule = SHARED_SCHEMA.find((entry) => entry.path === 'connections');

    assert.strictEqual(rule.materialize, false, 'the flag lives on the rule, beside the default it governs');
  });

  test('edge.providers.cloudflare.webAnalytics.enabled resolves true and is never written into a brand file', (t) => {
    const root = makeBrand('web-analytics', `{
  brand: { id: 'mini', name: 'MiniCo', url: 'https://mini.test' },
  edge: { providers: { cloudflare: { zone: 'zone-1' } } },
  targets: { web: { type: 'web' } },
}
`);
    cleanup(t, root);

    assert.strictEqual(loadConfig(root, 'web').config.edge.providers.cloudflare.webAnalytics.enabled, true);

    // The heal writes every missing default through the editor; this one is not among them
    const file = path.join(root, 'config', 'omega.json5');
    const raw = JSON5.parse(fs.readFileSync(file, 'utf8'));
    writeConfigValues(root, Object.fromEntries(missingDefaults(raw).map((entry) => [entry.path, entry.value])));

    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /webAnalytics/);
  });

  test('#793: a brand that authored a connections block still heals its OTHER holes', () => {
    const paths = missingDefaults({
      brand: { id: 'mini', name: 'MiniCo' },
      connections: { google: { enabled: true } },
    }).map((entry) => entry.path);

    assert.ok(!paths.some((dotted) => dotted.startsWith('connections')), 'the framework never fills in the rest of a brand\'s connections');
    assert.ok(paths.includes('marketing'), 'and the ordinary blocks are unaffected');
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
