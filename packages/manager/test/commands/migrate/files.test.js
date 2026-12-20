/**
 * Brand-root `omega migrate` over EVERY authored file the loader reads: the
 * brand's omega.json5 and its environment overlays, each target's own omega
 * files, and every `.env` the cascade reads (the brand root's and each
 * target's), one report block per file. Nothing outside the brand is touched.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const JSON5 = require('json5');

const { stageBrand, runMigrate, block } = require('../../lib/migrate-harness.js');
const { renameEnvKey } = require('../../../src/migrate/env-pass.js');
const { RETIRED_PATHS } = require('../../../src/migrate/retired-keys.js');

const BASE = `{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  targets: { web: { type: 'web' } },
}
`;

// Targets <name → type> whose framework legs have nothing to do, so the config
// and .env blocks are the whole story
function stageWithTargets(types) {
  const declared = Object.entries(types).map(([name, type]) => `${name}: { type: '${type}' }`).join(', ');
  const brand = stageBrand(BASE.replace("web: { type: 'web' }", declared));
  for (const [name, type] of Object.entries(types)) {
    jetpack.write(path.join(brand, 'targets', name, 'package.json'), JSON.stringify({ name, private: true, dependencies: { [`@omega.js/${type}`]: '*' } }));
    const framework = path.join(brand, 'node_modules', '@omega.js', type);
    jetpack.write(path.join(framework, 'package.json'), JSON.stringify({ name: `@omega.js/${type}`, exports: { './migrate': './migrate.js' } }));
    jetpack.write(path.join(framework, 'migrate.js'), 'module.exports = { migrateTarget: () => ({ due: [], changed: [], errors: [] }) };\n');
  }
  return brand;
}

function stageWithWebTarget() {
  return stageWithTargets({ web: 'web' });
}

// A target's own config/omega.json5 holding <source>
function writeOwnFile(brand, name, source) {
  const file = path.join(brand, 'targets', name, 'config', 'omega.json5');
  jetpack.write(file, source);
  return file;
}

const PARENT = `{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  company: { id: 'self' },
  targets: { web: { type: 'web' } },
}
`;

// The company brand itself: <brandSource> as its own config, <companySource> as its company tree's config
function stageCompanyBrand(companySource, brandSource = PARENT) {
  const brand = stageWithWebTarget();
  fs.writeFileSync(path.join(brand, 'config', 'omega.json5'), brandSource);
  const companyFile = path.join(brand, 'company', 'config', 'omega.json5');
  jetpack.write(companyFile, companySource);
  return { brand, companyFile };
}

describe('migrate-files', () => {
  test('migrate: an overlay and a target\'s own file are judged like the base, one block each', async (t) => {
    const brand = stageWithWebTarget();
    const overlay = path.join(brand, 'config', 'omega.production.json5');
    const local = path.join(brand, 'targets', 'web', 'config', 'omega.json5');
    jetpack.write(overlay, "{\n  // production only\n  translation: { exclude: ['docs'] },\n}\n");
    jetpack.write(local, "{\n  meta: { index: false },\n  bogus: { flavor: 'house' },\n}\n");

    const report = await runMigrate(t, brand);
    assert.match(block(report.text, 'config/omega.production.json5'), /due\s+move translation\.exclude → translation\.include/, report.text);
    const target = block(report.text, 'targets/web/config/omega.json5');
    assert.match(target, /due\s+config\.bogus\.flavor is not a key the schema declares; remove it by hand/, report.text);
    assert.doesNotMatch(target, /meta\.index/, 'a target\'s own file is judged as that target\'s layer');
    assert.match(block(report.text, 'config/omega.json5'), /no retired keys/);
    assert.strictEqual(report.code, 1);

    const converted = await runMigrate(t, brand, { execute: true });
    assert.deepStrictEqual(JSON5.parse(fs.readFileSync(overlay, 'utf8')).translation, { include: ['**', '!docs'] }, 'the overlay converted in place');
    assert.ok(fs.readFileSync(overlay, 'utf8').includes('// production only'), 'its comments survive');
    assert.match(block(converted.text, 'targets/web/config/omega.json5'), /due\s+config\.bogus\.flavor/, 'the by-hand residue is still owed');
    assert.strictEqual(converted.code, 1);
  });

  // ─── A target's own file is that target's entry ───
  test('migrate: a retired key at the root of a web target\'s own file is told its row and moves to that file\'s root', async (t) => {
    const brand = stageWithWebTarget();
    const own = writeOwnFile(brand, 'web', "{\n  currency: 'EUR',\n}\n");

    const report = await runMigrate(t, brand);
    assert.ok(block(report.text, 'targets/web/config/omega.json5').includes(`move currency → payment.currency = "EUR": ${RETIRED_PATHS['targets.web.currency'].why}`), report.text);

    const converted = await runMigrate(t, brand, { execute: true });
    assert.deepStrictEqual(JSON5.parse(fs.readFileSync(own, 'utf8')), { payment: { currency: 'EUR' } }, converted.text);
    assert.doesNotMatch(block(converted.text, 'targets/web/config/omega.json5'), /is not a key the schema declares/, converted.text);
  });

  test('migrate --execute: a retired block at the root of a web target\'s own file is removed with its reason, never a by-hand line', async (t) => {
    const brand = stageWithWebTarget();
    const own = writeOwnFile(brand, 'web', "{\n  extension: { chrome: 'x' },\n}\n");

    const { text } = await runMigrate(t, brand, { execute: true });

    const target = block(text, 'targets/web/config/omega.json5');
    assert.ok(target.includes(`removed extension → targets.extension.listings: ${RETIRED_PATHS['targets.web.extension'].why}`), text);
    assert.doesNotMatch(target, /config\.extension is not a key the schema declares/, text);
    assert.deepStrictEqual(JSON5.parse(fs.readFileSync(own, 'utf8')), {});
  });

  test('migrate --execute: a desktop target\'s own downloads.repo is removed with its reason, and the emptied downloads goes too', async (t) => {
    const brand = stageWithTargets({ desktop: 'desktop' });
    const own = writeOwnFile(brand, 'desktop', "{\n  downloads: { repo: 'x' },\n}\n");

    const { text } = await runMigrate(t, brand, { execute: true });

    const target = block(text, 'targets/desktop/config/omega.json5');
    assert.ok(target.includes(`removed downloads.repo → targets.desktop.releases.repo: ${RETIRED_PATHS['targets.desktop.downloads.repo'].why}`), text);
    assert.deepStrictEqual(JSON5.parse(fs.readFileSync(own, 'utf8')), {}, text);
  });

  test('migrate --execute: a backend target\'s own github.repo is removed with the per-type row\'s reason', async (t) => {
    const brand = stageWithTargets({ api: 'backend' });
    const own = writeOwnFile(brand, 'api', "{\n  github: { repo: 'x' },\n}\n");

    const { text } = await runMigrate(t, brand, { execute: true });

    assert.ok(block(text, 'targets/api/config/omega.json5').includes(`removed github.repo → ${RETIRED_PATHS['targets.backend.github.repo'].replacement}: ${RETIRED_PATHS['targets.backend.github.repo'].why}`), text);
    assert.strictEqual(JSON5.parse(fs.readFileSync(own, 'utf8')).github?.repo, undefined, text);
  });

  test('migrate --execute: a target\'s own entry in its own file converts as the brand file\'s entry, and its undeclared key is a by-hand line', async (t) => {
    const brand = stageWithTargets({ site: 'web' });
    const own = writeOwnFile(brand, 'site', "{\n  targets: { site: { devlog: { orgs: ['a'] }, bogus: 1 } },\n}\n");

    const { text } = await runMigrate(t, brand, { execute: true });

    assert.deepStrictEqual(JSON5.parse(fs.readFileSync(own, 'utf8')).targets.site.devlog, { providers: { ghostii: { orgs: ['a'] } } }, text);
    assert.match(block(text, 'targets/site/config/omega.json5'), /due\s+config\.targets\.site\.bogus is not a key the schema declares; remove it by hand/, text);
  });

  test('migrate --execute: seo.index in a web target\'s own file lands at its root meta.index, or its own entry\'s', async (t) => {
    const brand = stageWithWebTarget();
    const own = writeOwnFile(brand, 'web', '{\n  seo: { index: false },\n}\n');

    const root = await runMigrate(t, brand, { execute: true });
    const written = JSON5.parse(fs.readFileSync(own, 'utf8'));
    assert.deepStrictEqual([written.meta, written.seo?.index], [{ index: false }, undefined], root.text);
    assert.doesNotMatch(block(root.text, 'targets/web/config/omega.json5'), /is not a key the schema declares/, root.text);

    writeOwnFile(brand, 'web', '{\n  targets: { web: { seo: { index: false } } },\n}\n');
    const entry = await runMigrate(t, brand, { execute: true });
    const web = JSON5.parse(fs.readFileSync(own, 'utf8')).targets.web;
    assert.deepStrictEqual([web.meta, web.seo?.index], [{ index: false }, undefined], entry.text);
  });

  test('migrate --execute: seo.index in a base file with two web targets moves to both, one line each', async (t) => {
    const brand = stageWithTargets({ a: 'web', b: 'web' });
    const base = path.join(brand, 'config', 'omega.json5');
    fs.writeFileSync(base, fs.readFileSync(base, 'utf8').replace('targets:', 'seo: { index: false },\n  targets:'));

    const { text } = await runMigrate(t, brand, { execute: true });

    const parsed = JSON5.parse(fs.readFileSync(base, 'utf8'));
    assert.strictEqual(parsed.targets.a.meta.index, false, text);
    assert.strictEqual(parsed.targets.b.meta.index, false, text);
    assert.strictEqual(parsed.seo?.index, undefined, text);
    const lines = block(text, 'config/omega.json5');
    assert.match(lines, /changed\s+moved seo\.index → targets\.a\.meta\.index = false/, text);
    assert.match(lines, /changed\s+moved seo\.index → targets\.b\.meta\.index = false/, text);
  });

  test('migrate --execute: seo.index at the root of an overlay with no targets block moves under the brand\'s web target, and the brand loads', async (t) => {
    const brand = stageWithWebTarget();
    const overlay = path.join(brand, 'config', 'omega.production.json5');
    jetpack.write(overlay, '{\n  seo: { index: false },\n}\n');

    const { text } = await runMigrate(t, brand, { execute: true });

    const written = JSON5.parse(fs.readFileSync(overlay, 'utf8'));
    assert.deepStrictEqual([written.targets, written.seo?.index], [{ web: { meta: { index: false } } }, undefined], text);
    assert.match(block(text, 'config load'), /the brand config loads/, text);
  });

  test('migrate --execute: seo.index at the root of the company file moves under the brand\'s web target', async (t) => {
    const { brand, companyFile } = stageCompanyBrand('{\n  seo: { index: false },\n}\n', PARENT.replace("web: { type: 'web' }", "site: { type: 'web' }"));
    jetpack.write(path.join(brand, 'targets', 'site', 'package.json'), JSON.stringify({ name: 'site', private: true, dependencies: { '@omega.js/web': '*' } }));

    const { text } = await runMigrate(t, brand, { execute: true });

    const written = JSON5.parse(fs.readFileSync(companyFile, 'utf8'));
    assert.deepStrictEqual([written.targets, written.seo?.index], [{ site: { meta: { index: false } } }, undefined], text);
  });

  test('migrate --execute: seo.index in the seo sidecar is refused, the file byte-identical', async (t) => {
    const brand = stageWithWebTarget();
    const sidecar = path.join(brand, 'config', 'seo.json5');
    jetpack.write(sidecar, '{\n  index: false,\n}\n');

    const { text } = await runMigrate(t, brand, { execute: true });

    assert.ok(block(text, 'config/seo.json5').includes("refused seo.index: config/seo.json5 holds the seo section only: write `meta.index` in the web target's entry of config/omega.json5 by hand and delete `index` here, then run `omega migrate --execute` again"), text);
    assert.strictEqual(fs.readFileSync(sidecar, 'utf8'), '{\n  index: false,\n}\n');
  });

  test('migrate --execute: seo.index where no web target reads it is refused, nothing written', async (t) => {
    const brand = stageWithTargets({ api: 'backend', app: 'desktop' });
    const own = writeOwnFile(brand, 'api', '{\n  seo: { index: false },\n}\n');
    const base = path.join(brand, 'config', 'omega.json5');
    fs.writeFileSync(base, fs.readFileSync(base, 'utf8').replace("app: { type: 'desktop' }", "app: { type: 'desktop', seo: { index: false } }").replace('targets:', 'seo: { index: false },\n  targets:'));
    const before = [fs.readFileSync(own, 'utf8'), fs.readFileSync(base, 'utf8')];

    const { text } = await runMigrate(t, brand, { execute: true });

    const refusal = 'no web target reads it where it sits, so it has no `meta.index` to move to: delete it by hand, then run `omega migrate --execute` again';
    assert.ok(block(text, 'targets/api/config/omega.json5').includes(`refused seo.index: ${refusal}`), text);
    assert.ok(block(text, 'config/omega.json5').includes(`refused seo.index: ${refusal}`), text);
    assert.ok(block(text, 'config/omega.json5').includes(`refused targets.app.seo.index: ${refusal}`), text);
    assert.deepStrictEqual([fs.readFileSync(own, 'utf8'), fs.readFileSync(base, 'utf8')], before);
  });

  test('migrate: a file config\'s editor cannot rewrite still lists its other by-hand keys, and none inside a finding', async (t) => {
    const brand = stageWithWebTarget();
    jetpack.write(path.join(brand, 'config', 'omega.production.json5'), "{ payment: { products: [ { id: 'a', features: [ { id: 's', name: 'S' } ] } ] }, bogus: { flavor: 1 } }\n");

    const { text } = await runMigrate(t, brand);

    const overlay = block(text, 'config/omega.production.json5');
    assert.match(overlay, /error\s+config's editor cannot apply the lines above to this file, nothing written/, text);
    assert.match(overlay, /due\s+config\.bogus\.flavor is not a key the schema declares; remove it by hand/, text);
    assert.doesNotMatch(overlay, /config\.payment\.products\[0\]\.features.* is not a key the schema declares/, text);
  });

  test('migrate: a file config\'s editor cannot rewrite is that file\'s error, nothing written, and every later file still reports', async (t) => {
    const brand = stageWithWebTarget();
    const overlay = path.join(brand, 'config', 'omega.production.json5');
    const oneLine = "{ payment: { products: [ { id: 'a', features: [ { id: 's', name: 'S' } ] } ] } }\n";
    jetpack.write(overlay, oneLine);
    jetpack.write(path.join(brand, 'targets', 'web', 'config', 'omega.json5'), "{\n  translation: { exclude: ['docs'] },\n}\n");

    for (const execute of [false, true]) {
      const { text, code } = await runMigrate(t, brand, { execute });
      assert.match(block(text, 'config/omega.production.json5'), /error\s+config's editor cannot apply the lines above to this file, nothing written: Config edit '.*' produced unparseable output/, text);
      assert.match(block(text, 'targets/web/config/omega.json5'), /(due\s+move|changed\s+moved) translation\.exclude → translation\.include/, text);
      assert.strictEqual(fs.readFileSync(overlay, 'utf8'), oneLine);
      assert.strictEqual(code, 1);
    }
  });

  test('migrate: config/seo.json5 is read too, and an item\'s org moves to owner in that file', async (t) => {
    const brand = stageBrand(BASE);
    const sidecar = path.join(brand, 'config', 'seo.json5');
    jetpack.write(sidecar, "{\n  // parasite repos\n  github: {\n    content: [\n      { name: 'fixture-tool', org: 'Acme-Org' },\n    ],\n  },\n}\n");

    const report = await runMigrate(t, brand);
    assert.match(block(report.text, 'config/seo.json5'), /due\s+move (seo\.)?github\.content\[0\]\.org → (seo\.)?github\.content\[0\]\.owner = "Acme-Org"/, report.text);
    assert.strictEqual(report.code, 1);

    const converted = await runMigrate(t, brand, { execute: true });
    const written = fs.readFileSync(sidecar, 'utf8');
    assert.deepStrictEqual(JSON5.parse(written), { github: { content: [{ name: 'fixture-tool', owner: 'Acme-Org' }] } }, converted.text);
    assert.ok(written.includes('// parasite repos'), 'its comments survive');
    assert.strictEqual(fs.readFileSync(path.join(brand, 'config', 'omega.json5'), 'utf8'), BASE, 'the brand config is untouched');
  });

  test('migrate: a retired path at a list position reports once, as its row, never again as a strict line', async (t) => {
    const brand = stageBrand(BASE);
    jetpack.write(path.join(brand, 'config', 'seo.json5'), "{\n  github: { content: [{ name: 'fixture-tool', org: 'Acme-Org' }] },\n}\n");

    const report = await runMigrate(t, brand);
    const sidecar = block(report.text, 'config/seo.json5');
    assert.match(sidecar, /due\s+move (seo\.)?github\.content\[0\]\.org → /, report.text);
    assert.strictEqual(sidecar.match(/content\[0\]\.org/g).length, 1, report.text);
    assert.doesNotMatch(sidecar, /is not a key the schema declares/, report.text);
  });

  test('migrate: a sidecar author.token of env:NAME moves to author.tokenEnv, the name alone, comments kept', async (t) => {
    const brand = stageBrand(BASE);
    const sidecar = path.join(brand, 'config', 'seo.json5');
    jetpack.write(sidecar, "{\n  // parasite repos\n  github: {\n    content: [\n      { name: 'fixture-tool', author: { token: 'env:GH_SOCK' } },\n    ],\n  },\n}\n");

    const report = await runMigrate(t, brand);
    assert.ok(block(report.text, 'config/seo.json5').includes('move seo.github.content[0].author.token → seo.github.content[0].author.tokenEnv = "GH_SOCK"'), report.text);

    const converted = await runMigrate(t, brand, { execute: true });
    const written = fs.readFileSync(sidecar, 'utf8');
    assert.deepStrictEqual(JSON5.parse(written), { github: { content: [{ name: 'fixture-tool', author: { tokenEnv: 'GH_SOCK' } }] } }, converted.text);
    assert.ok(written.includes('// parasite repos'), 'its comments survive');
  });

  test('migrate: a literal sidecar author.token is refused, never converted, and the key stays', async (t) => {
    const brand = stageBrand(BASE);
    const sidecar = path.join(brand, 'config', 'seo.json5');
    const source = "{\n  github: {\n    content: [\n      { name: 'fixture-tool', author: { token: 'ghp_literal' } },\n    ],\n  },\n}\n";
    jetpack.write(sidecar, source);
    const line = 'refused seo.github.content[0].author.token: a token never lives in config; put it in .env as a variable and write author.tokenEnv: "<NAME>"';

    const report = await runMigrate(t, brand);
    assert.ok(block(report.text, 'config/seo.json5').includes(line), report.text);
    assert.strictEqual(report.code, 1);

    const executed = await runMigrate(t, brand, { execute: true });
    assert.ok(block(executed.text, 'config/seo.json5').includes(line), executed.text);
    assert.strictEqual(fs.readFileSync(sidecar, 'utf8'), source, 'the key stays');
    assert.strictEqual(executed.code, 1);
  });

  test('migrate: each target\'s .env is its own block, and a .env outside the brand is never read or written', async (t) => {
    const brand = stageWithWebTarget();
    const targetEnv = path.join(brand, 'targets', 'web', '.env');
    const outside = path.join(brand, '..', '.env');
    const stray = path.join(brand, 'tools', '.env');
    const retired = 'OAUTH2_GOOGLE_CLIENT_ID="value-marker-target"\n';
    jetpack.write(targetEnv, retired);
    jetpack.write(outside, 'OAUTH2_GOOGLE_CLIENT_SECRET="value-marker-outside"\n');
    jetpack.write(stray, 'OAUTH2_GOOGLE_CLIENT_SECRET="value-marker-stray"\n');

    const report = await runMigrate(t, brand);
    assert.match(block(report.text, 'targets/web/.env'), /due\s+rename OAUTH2_GOOGLE_CLIENT_ID → CONNECTIONS_GOOGLE_CLIENT_ID/, report.text);
    assert.doesNotMatch(report.text, /OAUTH2_GOOGLE_CLIENT_SECRET/, 'no file outside the brand root and its targets is read');
    assert.doesNotMatch(report.text, /value-marker/, 'a value never reaches the report');

    await runMigrate(t, brand, { execute: true });
    assert.strictEqual(fs.readFileSync(targetEnv, 'utf8'), retired.replace('OAUTH2_GOOGLE_CLIENT_ID=', 'CONNECTIONS_GOOGLE_CLIENT_ID='));
    assert.strictEqual(fs.readFileSync(outside, 'utf8'), 'OAUTH2_GOOGLE_CLIENT_SECRET="value-marker-outside"\n', 'outside the brand: never written');
    assert.strictEqual(fs.readFileSync(stray, 'utf8'), 'OAUTH2_GOOGLE_CLIENT_SECRET="value-marker-stray"\n', 'a folder no target owns: never written');
  });

  test('migrate --execute: the `KEY: value` spelling dotenv also reads is renamed too', async (t) => {
    const brand = stageBrand(BASE);
    const env = path.join(brand, '.env');
    jetpack.write(env, 'OAUTH2_GOOGLE_CLIENT_ID: value-marker-colon\nexport OAUTH2_GOOGLE_CLIENT_SECRET=value-marker-export\n');

    const { text, code } = await runMigrate(t, brand, { execute: true });

    assert.strictEqual(fs.readFileSync(env, 'utf8'), 'CONNECTIONS_GOOGLE_CLIENT_ID: value-marker-colon\nexport CONNECTIONS_GOOGLE_CLIENT_SECRET=value-marker-export\n');
    assert.match(block(text, '.env'), /changed\s+renamed OAUTH2_GOOGLE_CLIENT_ID → CONNECTIONS_GOOGLE_CLIENT_ID in place/);
    assert.strictEqual(code, undefined, text);
  });

  // ─── A parent brand's company config ───
  test('migrate: a retired key in the company config is named in its own block, nothing written, exit 1', async (t) => {
    const { brand, companyFile } = stageCompanyBrand("{\n  // the company's routes\n  translation: { exclude: ['docs'] },\n}\n");

    const report = await runMigrate(t, brand);

    assert.match(block(report.text, 'company/config/omega.json5'), /due\s+move translation\.exclude → translation\.include/, report.text);
    assert.strictEqual(fs.readFileSync(companyFile, 'utf8'), "{\n  // the company's routes\n  translation: { exclude: ['docs'] },\n}\n");
    assert.strictEqual(report.code, 1);
  });

  test('migrate --execute: the company config converts in place, comments kept, and a rerun is byte-identical', async (t) => {
    const { brand, companyFile } = stageCompanyBrand("{\n  // the company's routes\n  translation: { exclude: ['docs'] },\n}\n");

    const converted = await runMigrate(t, brand, { execute: true });
    const written = fs.readFileSync(companyFile, 'utf8');
    assert.deepStrictEqual(JSON5.parse(written).translation, { include: ['**', '!docs'] }, converted.text);
    assert.ok(written.includes("// the company's routes"), 'its comments survive');

    await runMigrate(t, brand, { execute: true });
    assert.strictEqual(fs.readFileSync(companyFile, 'utf8'), written);
  });

  test('migrate --execute: a company environment overlay is its own block, converted the same way', async (t) => {
    const { brand } = stageCompanyBrand('{}\n');
    const overlay = path.join(brand, 'company', 'config', 'omega.production.json5');
    jetpack.write(overlay, "{\n  translation: { exclude: ['docs'] },\n}\n");

    const report = await runMigrate(t, brand);
    assert.match(block(report.text, 'company/config/omega.production.json5'), /due\s+move translation\.exclude → translation\.include/, report.text);

    await runMigrate(t, brand, { execute: true });
    assert.deepStrictEqual(JSON5.parse(fs.readFileSync(overlay, 'utf8')).translation, { include: ['**', '!docs'] });
  });

  test('migrate: a key the schema refuses in the company config is a by-hand line', async (t) => {
    const { brand } = stageCompanyBrand('{\n  bogus: 1,\n}\n');

    const report = await runMigrate(t, brand);

    assert.match(block(report.text, 'company/config/omega.json5'), /due\s+config\.bogus is not a key the schema declares; remove it by hand/, report.text);
  });

  test('migrate --execute: an untyped company entry named for a framework is judged as that framework, and no type is written', async (t) => {
    const { brand, companyFile } = stageCompanyBrand("{\n  targets: { desktop: { platforms: { win: { signing: { strategy: 'cloud' } } } } },\n}\n");

    const report = await runMigrate(t, brand);
    assert.ok(block(report.text, 'company/config/omega.json5').includes('move targets.desktop.platforms.win → targets.desktop.platforms.windows = {"signing":{"strategy":"cloud"}}'), report.text);

    const converted = await runMigrate(t, brand, { execute: true });
    assert.deepStrictEqual(JSON5.parse(fs.readFileSync(companyFile, 'utf8')).targets, { desktop: { platforms: { windows: { signing: { strategy: 'cloud' } } } } }, converted.text);
  });

  test('migrate: an untyped company entry takes the type of the brand\'s own target of that name', async (t) => {
    const { brand } = stageCompanyBrand("{\n  targets: { shop: { translation: { exclude: ['docs'] } } },\n}\n", "{\n  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },\n  company: { id: 'self' },\n  targets: { web: { type: 'web' }, shop: { type: 'web' } },\n}\n");
    jetpack.write(path.join(brand, 'targets', 'shop', 'package.json'), JSON.stringify({ name: 'shop', private: true, dependencies: { '@omega.js/web': '*' } }));

    const report = await runMigrate(t, brand);

    assert.match(block(report.text, 'company/config/omega.json5'), /due\s+move targets\.shop\.translation\.exclude → targets\.shop\.translation\.include/, report.text);
  });

  test('migrate: an untyped company entry no type can be found for is one by-hand line, and nothing inside it is judged', async (t) => {
    const { brand } = stageCompanyBrand("{\n  targets: { docs: { translation: { exclude: ['docs'] }, bogus: 1 } },\n}\n");

    const report = await runMigrate(t, brand);
    const company = block(report.text, 'company/config/omega.json5');

    assert.match(company, /due\s+targets\.docs names no target type here, so it was not judged; check it by hand/, report.text);
    assert.doesNotMatch(company, /translation|bogus/, report.text);
  });

  test('migrate: a brand root with no company folder gets no company block', async (t) => {
    const brand = stageWithWebTarget();

    const report = await runMigrate(t, brand);

    assert.strictEqual(block(report.text, 'company/config/omega.json5'), null, report.text);
  });

  test('migrate --execute: a company config still carrying `brands` is named by its row and the key is deleted', async (t) => {
    const { brand, companyFile } = stageCompanyBrand("{\n  brands: ['..'],\n}\n");

    const report = await runMigrate(t, brand);
    assert.match(block(report.text, 'company/config/omega.json5'), /due\s+remove brands → nothing: the machine registry ~\/\.omega\/brands\.json says where each brand sits/, report.text);

    await runMigrate(t, brand, { execute: true });
    assert.strictEqual(JSON5.parse(fs.readFileSync(companyFile, 'utf8')).brands, undefined);
  });

  // ─── Every retired .env name, in every layer the brand owns ───
  test('migrate: the AI twins are named for their rename by key, never by value, and the run exits 1', async (t) => {
    const brand = stageBrand(BASE);
    const source = 'OMEGA_OPENAI_API_KEY="value-marker-openai"\nOMEGA_ANTHROPIC_API_KEY="value-marker-anthropic"\n';
    jetpack.write(path.join(brand, '.env'), source);

    const { text, code } = await runMigrate(t, brand);

    const env = block(text, '.env');
    assert.match(env, /due\s+rename OMEGA_OPENAI_API_KEY → OPENAI_API_KEY/, text);
    assert.match(env, /due\s+rename OMEGA_ANTHROPIC_API_KEY → ANTHROPIC_API_KEY/, text);
    assert.doesNotMatch(text, /value-marker/, 'a value never reaches the report');
    assert.strictEqual(fs.readFileSync(path.join(brand, '.env'), 'utf8'), source);
    assert.strictEqual(code, 1);
  });

  test('migrate --execute: every renamed key keeps its value byte for byte, and every other line is unchanged', async (t) => {
    const brand = stageBrand(BASE);
    const env = path.join(brand, '.env');
    const source = [
      '# AI',
      'OMEGA_OPENAI_API_KEY="value-marker-1"',
      'OMEGA_ANTHROPIC_API_KEY=value-marker-2 # keep me',
      'OAUTH2_SPOTIFY_CLIENT_ID="value-marker-3"',
      'OAUTH2_DISCORD_CLIENT_SECRET="value-marker-4"',
      'OAUTH2_ACME_CLIENT_ID="value-marker-5"',
      'OAUTH2_GOOGLE_CLIENT_ID="value-marker-6"',
      'OAUTH2_REDIRECT_URI="value-marker-7"',
      'MY_OAUTH2_GOOGLE_CLIENT_ID="value-marker-8"',
      'BACKEND_MANAGER_KEY="value-marker-9"',
      'BACKEND_MANAGER_WEBHOOK_KEY="value-marker-10"',
      'WIN_CSC_LINK="value-marker-11"',
      '',
    ].join('\n');
    jetpack.write(env, source);

    const { text, code } = await runMigrate(t, brand, { execute: true });

    const renamed = [
      ['OMEGA_OPENAI_API_KEY=', 'OPENAI_API_KEY='],
      ['OMEGA_ANTHROPIC_API_KEY=', 'ANTHROPIC_API_KEY='],
      ['OAUTH2_SPOTIFY_CLIENT_ID=', 'CONNECTIONS_SPOTIFY_CLIENT_ID='],
      ['OAUTH2_DISCORD_CLIENT_SECRET=', 'CONNECTIONS_DISCORD_CLIENT_SECRET='],
      ['OAUTH2_ACME_CLIENT_ID=', 'CONNECTIONS_ACME_CLIENT_ID='],
      ['\nOAUTH2_GOOGLE_CLIENT_ID=', '\nCONNECTIONS_GOOGLE_CLIENT_ID='],
      ['BACKEND_MANAGER_KEY=', 'OMEGA_ADMIN_KEY='],
      ['BACKEND_MANAGER_WEBHOOK_KEY=', 'OMEGA_WEBHOOK_KEY='],
    ].reduce((text, [from, to]) => text.replace(from, to), source);
    assert.strictEqual(fs.readFileSync(env, 'utf8'), renamed, text);
    assert.doesNotMatch(block(text, '.env'), /OAUTH2_REDIRECT_URI|MY_OAUTH2|WIN_CSC_LINK/, text);
    assert.doesNotMatch(text, /value-marker/, 'a value never reaches the report');
    assert.strictEqual(code, undefined, text);
  });

  test('migrate --execute: the signing box\'s logon pair is named for deletion by hand, and the line stays', async (t) => {
    const brand = stageBrand(BASE);
    const source = 'WIN_RUNNER_LOGON_ACCOUNT="value-marker-account"\n';
    jetpack.write(path.join(brand, '.env'), source);

    const { text } = await runMigrate(t, brand, { execute: true });

    assert.match(block(text, '.env'), /due\s+delete WIN_RUNNER_LOGON_ACCOUNT by hand: retired outright/, text);
    assert.strictEqual(fs.readFileSync(path.join(brand, '.env'), 'utf8'), source);
  });

  test('migrate --execute: the backend\'s old https-port line is named for deletion by hand, and the file is byte-identical', async (t) => {
    const brand = stageBrand(BASE);
    const source = 'BEM_HTTPS_PORT="8443"\n';
    jetpack.write(path.join(brand, '.env'), source);

    const { text } = await runMigrate(t, brand, { execute: true });

    assert.match(block(text, '.env'), /due\s+delete BEM_HTTPS_PORT by hand: retired outright/, text);
    assert.strictEqual(fs.readFileSync(path.join(brand, '.env'), 'utf8'), source);
  });

  test('migrate: a target\'s old test-runner line is named for deletion by hand, and the report exits 1', async (t) => {
    const brand = stageWithWebTarget();
    jetpack.write(path.join(brand, 'targets', 'web', '.env'), 'BEM_TEST_RUNNER=1\n');

    const { text, code } = await runMigrate(t, brand);

    assert.match(block(text, 'targets/web/.env'), /due\s+delete BEM_TEST_RUNNER by hand: retired outright/, text);
    assert.strictEqual(code, 1);
  });

  test('migrate --execute: two old names for one new name are both refused, each naming the other, the file untouched', async (t) => {
    const brand = stageBrand(BASE);
    const source = 'OMEGA_OPENAI_API_KEY="value-marker-1"\nBACKEND_MANAGER_OPENAI_API_KEY="value-marker-2"\n';
    jetpack.write(path.join(brand, '.env'), source);

    const { text, code } = await runMigrate(t, brand, { execute: true });

    const env = block(text, '.env');
    const again = 'keep one of the two lines by hand, then run `omega migrate --execute` again';
    assert.ok(env.includes(`refused OMEGA_OPENAI_API_KEY → OPENAI_API_KEY: BACKEND_MANAGER_OPENAI_API_KEY in this file renames to OPENAI_API_KEY too; ${again}`), text);
    assert.ok(env.includes(`refused BACKEND_MANAGER_OPENAI_API_KEY → OPENAI_API_KEY: OMEGA_OPENAI_API_KEY in this file renames to OPENAI_API_KEY too; ${again}`), text);
    assert.strictEqual(fs.readFileSync(path.join(brand, '.env'), 'utf8'), source);
    assert.strictEqual(code, 1);
  });

  test('migrate --execute: an old name beside its new name is refused, the file untouched', async (t) => {
    const brand = stageBrand(BASE);
    const source = 'OMEGA_OPENAI_API_KEY="value-marker-1"\nOPENAI_API_KEY="value-marker-2"\n';
    jetpack.write(path.join(brand, '.env'), source);

    const { text, code } = await runMigrate(t, brand, { execute: true });

    assert.match(block(text, '.env'), /error\s+refused OMEGA_OPENAI_API_KEY → OPENAI_API_KEY: OPENAI_API_KEY is already in this file/, text);
    assert.strictEqual(fs.readFileSync(path.join(brand, '.env'), 'utf8'), source);
    assert.strictEqual(code, 1);
  });

  test('migrate --execute: the company tree\'s .env is its own block, renamed in place', async (t) => {
    const { brand } = stageCompanyBrand('{}\n');
    const companyEnv = path.join(brand, 'company', '.env');
    jetpack.write(companyEnv, 'OMEGA_OPENAI_API_KEY="value-marker-company"\n');

    const { text } = await runMigrate(t, brand, { execute: true });

    assert.match(block(text, 'company/.env'), /changed\s+renamed OMEGA_OPENAI_API_KEY → OPENAI_API_KEY in place/, text);
    assert.strictEqual(fs.readFileSync(companyEnv, 'utf8'), 'OPENAI_API_KEY="value-marker-company"\n');
  });

  test('migrate: a brand root with no company folder gets no company .env block', async (t) => {
    const brand = stageWithWebTarget();
    jetpack.write(path.join(brand, '.env'), 'OMEGA_OPENAI_API_KEY="value-marker"\n');

    const report = await runMigrate(t, brand);

    assert.strictEqual(block(report.text, 'company/.env'), null, report.text);
  });

  // The pass refuses whenever the rename changed nothing, so "renamed in place"
  // is never printed over an untouched file: the helper's no-op is that signal.
  test('renameEnvKey leaves a file with no assignment of the key byte-identical', () => {
    const source = '# OAUTH2_GOOGLE_CLIENT_ID=commented out\nGH_TOKEN="x"\nNOTE="OAUTH2_GOOGLE_CLIENT_ID=inside a value"\n';

    assert.strictEqual(renameEnvKey(source, 'OAUTH2_GOOGLE_CLIENT_ID', 'CONNECTIONS_GOOGLE_CLIENT_ID'), source);
  });
});
