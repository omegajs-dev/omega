// Tests for the workspace `defaults` ensure op — the self-healing config
// ([#478](https://github.com/Omega-JS-Stack/omega/issues/478)): every manage
// run materializes the schema-defaulted blocks a brand's omega.json5 is
// missing, with the schema's own description as the guiding comment, and never
// rewrites a value the brand authored. Real files in a temp dir, no mocks.

const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const JSON5 = require('json5');

const defaultsOp = require('../src/services/workspace/ensure/defaults.js');

// A hand-authored brand config: comments and blank lines are load-bearing,
// marketing is switched OFF against the schema default, and whole sections
// (search, monitoring, …) have never been written.
const AUTHORED = `// Fixture Brand — hand-edited
{
  brand: {
    id: 'fixture-brand', // single quotes, stay single
    name: "Fixture Brand",
  },

  /* marketing — the brand disabled pruning on purpose */
  marketing: {
    prune: {
      enabled: false,
    },
  },

  targets: {
    web: { type: 'web' },
  },
}
`;

function makeBrand(contents = AUTHORED) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-config-defaults-'));
  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  fs.writeFileSync(path.join(root, 'config', 'omega.json5'), contents);
  return root;
}

const configPath = (root) => path.join(root, 'config', 'omega.json5');
const read = (root) => fs.readFileSync(configPath(root), 'utf8');

describe('config-defaults', () => {
  test('defaults: a config missing a schema-defaulted block gains it, comments intact', async () => {
    const root = makeBrand();

    const result = await defaultsOp({ brandRoot: root, options: {} });

    const source = read(root);
    const parsed = JSON5.parse(source);

    assert.strictEqual(parsed.marketing.campaigns.enabled, true, 'the missing sibling block materialized');
    assert.strictEqual(parsed.search.providers.searchConsole.enabled, true, 'a whole missing section materialized');
    assert.deepStrictEqual(parsed.search.providers.searchConsole.sitemapPaths, ['/sitemap.xml']);

    // Every authored byte survives: comments, quote style, blank lines
    assert.ok(source.includes('// Fixture Brand — hand-edited'));
    assert.ok(source.includes("id: 'fixture-brand', // single quotes, stay single"));
    assert.ok(source.includes('/* marketing — the brand disabled pruning on purpose */'));

    // Every materialized key carries the schema's own guiding comment, wrapped
    // at its own indent
    assert.match(source, /\n {8}\/\/ false = skip sitemap submission to Google Search Console\.\n {8}submitSitemap: true,/);
    assert.match(source, /\/\/ Role-level switch for email marketing[\s\S]*?\n {6}enabled: true,/);

    assert.ok(result.output.defaults.materialized.includes('search'), 'the run output names what was healed');
  });

  test('#793: a resolution-only default (connections) is never written into the brand file', async () => {
    // `materialize: false` on the schema rule: the connection cards' presentation
    // resolves from the framework and is never copied into a brand's config,
    // where it would drift from the framework it came from.
    const root = makeBrand();

    const result = await defaultsOp({ brandRoot: root, options: {} });

    const source = read(root);
    const parsed = JSON5.parse(source);

    assert.strictEqual(parsed.connections, undefined, `the brand file gained no connections block: ${source}`);
    assert.ok(!source.includes('Per-provider user-connection settings'), 'nor its schema description as a comment');
    assert.ok(!result.output.defaults.materialized.includes('connections'), 'and the run never claims to have healed one');
    assert.ok(result.output.defaults.materialized.includes('search'), 'while the ordinary blocks still materialize');
  });

  test('#883: the repo block is never materialized, because its presence IS the switch', async () => {
    // A defaulted `repo: { provider: 'github' }` would say every brand hosts its
    // source somewhere, and the repo service would run for a brand that declared
    // nothing.
    const root = makeBrand();

    const result = await defaultsOp({ brandRoot: root, options: {} });

    assert.strictEqual(JSON5.parse(read(root)).repo, undefined);
    assert.ok(!result.output.defaults.materialized.includes('repo'));
  });

  test('#943: a target-only default (web meta.index) lands under targets.<name>, where loadConfig reads it', async () => {
    const { missingDefaults, deepMerge, undeclaredAuthoredPaths } = require('@omega.js/config');
    const root = makeBrand();

    const result = await defaultsOp({ brandRoot: root, options: {} });

    const parsed = JSON5.parse(read(root));
    assert.strictEqual(parsed.targets.web.meta.index, true, 'the web refinement materialized in the web entry');
    assert.strictEqual(parsed.meta, undefined, 'never at the root, which the strict schema reads as shared');
    assert.deepStrictEqual(undeclaredAuthoredPaths(parsed), [], 'the healed file still validates');
    assert.ok(result.output.defaults.materialized.includes('targets.web.meta'));

    const { targets, ...shared } = parsed;
    assert.deepStrictEqual(missingDefaults(deepMerge(shared, targets.web), 'web'), [], 'the web view carries every default');
    assert.strictEqual(await defaultsOp({ brandRoot: root, options: {} }), null, 'and a second run is a no-op');
  });

  test('#943: a target that already answers its own default is left alone', async () => {
    const root = makeBrand(AUTHORED.replace("web: { type: 'web' },", "web: { type: 'web', meta: { index: false } },"));

    await defaultsOp({ brandRoot: root, options: {} });

    assert.strictEqual(JSON5.parse(read(root)).targets.web.meta.index, false);
  });

  test('defaults: a value the brand authored is never overwritten', async () => {
    const root = makeBrand();

    await defaultsOp({ brandRoot: root, options: {} });

    const parsed = JSON5.parse(read(root));
    assert.strictEqual(parsed.marketing.prune.enabled, false, 'the brand\'s own decision stands');
    assert.strictEqual(parsed.brand.id, 'fixture-brand');
  });

  test('defaults: marketing.prune.enabled materializes TRUE for a brand that never wrote it', async () => {
    const root = makeBrand(`{
  brand: { id: 'fixture-brand', name: 'Fixture Brand' },
}
`);

    await defaultsOp({ brandRoot: root, options: {} });

    assert.strictEqual(JSON5.parse(read(root)).marketing.prune.enabled, true);
  });

  test('defaults: a second run heals nothing and leaves the file byte-identical', async () => {
    const root = makeBrand();

    await defaultsOp({ brandRoot: root, options: {} });
    const healed = read(root);

    const second = await defaultsOp({ brandRoot: root, options: {} });

    assert.strictEqual(read(root), healed, 'not one byte rewritten');
    assert.strictEqual(second, null, 'a converged config is a plain no-op');
  });

  test('defaults: a dry run reports the blocks and writes nothing', async () => {
    const root = makeBrand();
    const before = read(root);

    const result = await defaultsOp({ brandRoot: root, options: { dryRun: true } });

    assert.strictEqual(read(root), before, 'a dry run never touches the file');
    assert.ok(result.output.defaults.planned.includes('search'));
  });

  test('defaults: a brand root with no config/omega.json5 steps aside', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-config-defaults-none-'));

    assert.strictEqual(await defaultsOp({ brandRoot: root, options: {} }), null);
  });

  test('defaults op is registered in the workspace OPERATIONS, right after config', () => {
    const { OPERATIONS } = require('../src/config.js');
    const names = OPERATIONS.workspace.map((op) => op.name);

    assert.ok(OPERATIONS.workspace.some((op) => op.name === 'defaults' && op.ensure === true));
    assert.strictEqual(names.indexOf('defaults'), names.indexOf('config') + 1, 'heals only after the config is known sane');
  });

  test('manager DEFAULTS derive from the schema — one home per default', () => {
    const { DEFAULTS } = require('../src/config.js');
    const { schemaDefaults } = require('@omega.js/config');

    // The schema answer reaches every manager read site through DEFAULTS…
    assert.strictEqual(DEFAULTS.search.providers.searchConsole.enabled, schemaDefaults().search.providers.searchConsole.enabled);
    assert.strictEqual(DEFAULTS.marketing.prune.enabled, true);
    assert.strictEqual(DEFAULTS.inbound.chat.providers.chatsy.enabled, true);
    const schema = schemaDefaults();
    for (const name of ['enabled', 'server.enabled', 'assets.enabled', 'payment.enabled', 'seo.enabled', 'certificates.enabled', 'account.enabled']) {
      const read = (config) => name.split('.').reduce((node, key) => node?.[key], config);
      assert.strictEqual(read(schema), true, `${name} is a schema default`);
      assert.strictEqual(read(DEFAULTS), true, `${name} reaches the manager from its schema default`);
    }

    assert.strictEqual(DEFAULTS.edge.providers.cloudflare.settings.ssl, schema.edge.providers.cloudflare.settings.ssl);

    // …and the service-owned data the schema does not declare still lives here
    assert.strictEqual(DEFAULTS.analytics.providers.google.currency, 'USD');
  });

  test('no key in MANAGER_DEFAULTS has a schema default', () => {
    const { MANAGER_DEFAULTS } = require('../src/config.js');
    const { schemaDefaults, TARGETS } = require('@omega.js/config');
    const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
    const leaves = (node, prefix) => Object.entries(node).flatMap(([key, value]) => {
      const dotted = prefix ? `${prefix}.${key}` : key;
      return isObject(value) && Object.keys(value).length > 0 ? leaves(value, dotted) : [dotted];
    });

    // A schema default at the leaf, above it, or below an empty manager leaf is a second home
    const defaulted = (defaults, dotted) => {
      let node = defaults;
      for (const name of dotted.split('.')) {
        if (!isObject(node) || !(name in node)) return false;
        node = node[name];
        if (!isObject(node)) return true;
      }
      return true;
    };

    const views = [schemaDefaults(), ...TARGETS.map((target) => schemaDefaults(target))];
    const twins = leaves(MANAGER_DEFAULTS, '').filter((dotted) => views.some((defaults) => defaulted(defaults, dotted)));

    assert.deepStrictEqual(twins, [], 'each of these defaults has two homes: the schema and MANAGER_DEFAULTS');
  });
});
