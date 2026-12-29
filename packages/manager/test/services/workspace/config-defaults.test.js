// Tests for the workspace `defaults` ensure op: a manage run writes no default of
// omega's own into a brand's omega.json5, so a company's answer reaches the brand,
// and names each line an earlier run left over one. Which lines those are is
// @omega.js/config's `defaultsOver` suite. Real brands in a temp dir, no mocks.

require('../../lib/machine-floor.js');

const assert = require('node:assert/strict');
const { describe, test, mkTmp, writeTree, captureConsole } = require('@omega.js/devkit/test');
const path = require('node:path');
const { stripVTControlCharacters } = require('node:util');
const { loadConfig, schemaDefaults, deepMerge } = require('@omega.js/config');

const defaultsOp = require('../../../src/services/workspace/ensure/defaults.js');
const { runManage } = require('../../../src/manage.js');
const { companyMachine } = require('../../lib/company-machine.js');
const { readConfigSource } = require('../../lib/config-fixture.js');
const { installedMachine } = require('../../lib/fake-claude.js');
const { toolProbe } = require('../../lib/tool-probe.js');

// `claude` is on the machine with the plugin current, and no question is asked.
// A run writes into the env it is handed, so each case takes a copy.
const BASE = { ...installedMachine().claudeOnPath(), OMEGA_NON_INTERACTIVE: '1' };

/** A brand monorepo with a website, `lines` the rest of its hand-commented config. */
function stageBrand(lines) {
  return writeTree({
    'config/omega.json5': `// Fixture Brand, by hand
{
  brand: {
    id: 'fixture-brand', // single quotes, stay single
    name: "Fixture Brand",
    url: 'https://fixture-brand.test',
  },
  ${lines}
  targets: { web: { type: 'web' } },
}
`,
    'package.json': JSON.stringify({ name: 'fixture-brand', private: true, workspaces: ['targets/*'] }),
    'targets/web/package.json': JSON.stringify({ name: 'fixture-web', private: true }),
  }, 'omega-config-defaults-');
}

/** The workspace step of `omega manage` over a brand: its result, and the lines the run printed. */
async function manageWorkspace(t, root, env) {
  const lines = captureConsole(t, ['log', 'warn']);
  const report = await runManage(root, { service: 'workspace', env, execFn: toolProbe() });

  return { result: report.results.workspace, printed: lines.map((line) => stripVTControlCharacters(line)) };
}

describe('config-defaults', () => {
  test('a brand of a company keeps its file byte for byte, and what it does not say comes from the company', async (t) => {
    const { env } = companyMachine(`{
  marketing: { newsletter: { enabled: true } },
  payment: { currency: 'EUR' },
  translation: { default: 'de' },
}`, { base: BASE });
    const root = stageBrand("company: { id: 'fixture-co' },");
    const before = readConfigSource(root);

    await manageWorkspace(t, root, env);

    assert.strictEqual(readConfigSource(root), before);
    const { config } = loadConfig(root, undefined, { env });
    assert.deepStrictEqual([config.marketing.newsletter.enabled, config.payment.currency, config.translation.default], [true, 'EUR', 'de']);
  });

  test('a brand with no company keeps its file too, resolves every default, and has no line named', async (t) => {
    const env = { ...BASE };
    // A line that repeats omega's default hides nobody's answer here
    const root = stageBrand("payment: { currency: 'USD' },");
    const before = readConfigSource(root);

    const { result } = await manageWorkspace(t, root, env);

    assert.strictEqual(readConfigSource(root), before);
    const { config } = loadConfig(path.join(root, 'targets', 'web'), 'web', { env });
    assert.deepStrictEqual(deepMerge(config, schemaDefaults('web')), config, 'laying every default over the loaded config changes nothing');
    assert.deepStrictEqual(result.output.defaults.overCompany, []);
  });

  test('a line that holds omega\'s default over the company\'s answer is named once with both values, kept, and warns nobody', async (t) => {
    const { env } = companyMachine("{ payment: { currency: 'EUR' } }", { base: BASE });
    const root = stageBrand("company: { id: 'fixture-co' }, payment: { currency: 'USD' },");
    const before = readConfigSource(root);

    const { result, printed } = await manageWorkspace(t, root, env);

    const named = printed.filter((line) => line.includes('payment.currency'));
    assert.strictEqual(named.length, 1, `one line names the path: ${printed.join('\n')}`);
    for (const said of ['"USD"', '"EUR"']) assert.ok(named[0].includes(said), `${said} is missing from: ${named[0]}`);
    assert.deepStrictEqual(result.output.defaults.overCompany, ['payment.currency']);
    assert.strictEqual(readConfigSource(root), before);
    assert.strictEqual(result.status, 'success', `the run is not warned: ${JSON.stringify(result.warned)}`);
  });

  test('defaults: a brand root with no config/omega.json5 steps aside', async () => {
    const root = mkTmp('omega-config-defaults-none-');

    assert.strictEqual(await defaultsOp({ brandRoot: root, options: {} }), null);
  });

  test('defaults op is registered in the workspace OPERATIONS, right after config', () => {
    const { OPERATIONS } = require('../../../src/config.js');
    const names = OPERATIONS.workspace.map((op) => op.name);

    assert.ok(OPERATIONS.workspace.some((op) => op.name === 'defaults' && op.ensure === true));
    assert.strictEqual(names.indexOf('defaults'), names.indexOf('config') + 1, 'reads the file only after it is known sane');
  });

  test('manager DEFAULTS derive from the schema: one home per default', () => {
    const { DEFAULTS } = require('../../../src/config.js');

    // The schema answer reaches every manager read site through DEFAULTS…
    assert.strictEqual(DEFAULTS.search.providers.searchConsole.enabled, schemaDefaults().search.providers.searchConsole.enabled);
    assert.deepStrictEqual([DEFAULTS.marketing.campaigns.enabled, DEFAULTS.marketing.newsletter.enabled, DEFAULTS.marketing.prune.enabled], [true, true, false]);
    assert.strictEqual(DEFAULTS.inbound.chat.providers.chatsy.enabled, true);
    const schema = schemaDefaults();
    for (const name of ['enabled', 'server.enabled', 'assets.enabled', 'payment.enabled', 'seo.enabled', 'certificates.enabled', 'account.enabled']) {
      const read = (config) => name.split('.').reduce((node, key) => node?.[key], config);
      assert.strictEqual(read(schema), true, `${name} is a schema default`);
      assert.strictEqual(read(DEFAULTS), true, `${name} reaches the manager from its schema default`);
    }

    assert.strictEqual(DEFAULTS.edge.providers.cloudflare.settings.ssl, schema.edge.providers.cloudflare.settings.ssl);

    // …and the service-owned data the schema does not declare still lives here
    assert.strictEqual(DEFAULTS.analytics.providers.google.timeZone, 'America/Los_Angeles');
    // …but no currency: a default of its own would win over the one the brand sells in
    assert.strictEqual(DEFAULTS.analytics.providers.google.currency ?? null, null);
  });

  test('no key in MANAGER_DEFAULTS has a schema default', () => {
    const { MANAGER_DEFAULTS } = require('../../../src/config.js');
    const { TARGETS } = require('@omega.js/config');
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
