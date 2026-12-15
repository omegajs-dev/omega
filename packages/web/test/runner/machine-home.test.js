/**
 * A web suite in a brand's `omega test` run starts on a copy of the brand list the
 * verb runs on: the brand still finds its company there, and a test brand a suite
 * loads lands in the copy, never in the list under HOME.
 *
 * The suite is a child in the brand's target, on the env a verb hands its runner,
 * whose HOME is a folder the case made: "the real list" is a file the case owns.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, run, describeRun, machineEnv, writeTree } = require('@omega.js/web/test');
const { recordBrand } = require('../../dist/vendor/config/index.js');
const { RUN_FACTS_ENV, writeRunFacts } = require('../../dist/vendor/devkit/test/run-facts.js');
const { webTarget } = require('../lib/web-target.js');

const DOOR = require.resolve('@omega.js/web/test');
const CONFIG = require.resolve('../../dist/vendor/config/index.js');

// A company brand on the machine, and a sub-brand that names it.
const COMPANY = {
  'config/omega.json5': `{
    brand: { id: 'acme-co', name: 'Acme Co', url: 'https://acme.example.com' },
    company: { id: 'self' },
  }`,
  'company/config/omega.json5': '{}',
};
const BRAND = `{
  brand: { id: 'acme-site', name: 'Acme Site', url: 'https://site.acme.example.com' },
  company: { id: 'acme-co' },
  targets: { web: { type: 'web' } },
}`;
const STRAY = { 'config/omega.json5': "{ brand: { id: 'stray-test-brand', name: 'Stray', url: 'https://stray.example.com' } }" };

describe('machine home', () => {
  test('a suite of a brand\'s omega test run resolves the brand\'s company, and a test brand it loads stays out of the list under HOME', () => {
    const home = mkTmp('omega-web-machine-home-');
    const company = writeTree(COMPANY, 'omega-web-company-');
    const target = webTarget({}, 'omega-web-machine-brand-', { brand: { 'config/omega.json5': BRAND } });
    const brandRoot = path.join(target, '..', '..');
    const homeEnv = ownEnv({ OMEGA_HOME: path.join(home, '.omega') });
    recordBrand({ id: 'acme-co', root: company, name: 'Acme Co', url: 'https://acme.example.com' }, { env: homeEnv });
    recordBrand({ id: 'acme-site', root: brandRoot, name: 'Acme Site', url: 'https://site.acme.example.com' }, { env: homeEnv });
    const list = path.join(home, '.omega', 'brands.json');
    const bytes = fs.readFileSync(list);
    const stray = writeTree(STRAY, 'omega-web-stray-');
    const facts = writeRunFacts(mkTmp('omega-web-run-'), {});
    const report = path.join(mkTmp('omega-web-report-'), 'seen.json');
    const script = `
      require(${JSON.stringify(DOOR)});
      const fs = require('node:fs');
      const { loadConfig } = require(${JSON.stringify(CONFIG)});
      const brand = loadConfig(${JSON.stringify(brandRoot)});
      const loaded = loadConfig(${JSON.stringify(stray)});
      fs.writeFileSync(process.argv[1], JSON.stringify({ company: brand.config.company.name, errors: [...brand.errors, ...loaded.errors] }));
    `;
    const env = machineEnv(home, { [RUN_FACTS_ENV]: facts });

    const result = run(process.execPath, ['-e', script, report], { cwd: target, env });

    assert.strictEqual(result.status, 0, describeRun(result));
    const seen = JSON.parse(fs.readFileSync(report, 'utf8'));
    assert.deepStrictEqual(seen.errors, [], 'both loads are clean');
    assert.strictEqual(seen.company, 'Acme Co', 'the brand resolved its company through the copied list');
    assert.strictEqual('stray-test-brand' in JSON.parse(fs.readFileSync(list, 'utf8')), false, 'the test brand is not in the list under HOME');
    assert.deepStrictEqual(fs.readFileSync(list), bytes, 'the list under HOME keeps its bytes');
  });
});
