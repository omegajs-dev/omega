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

const BASE = `{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  targets: { web: { type: 'web' } },
}
`;

// A web target whose framework leg has nothing to do, so the config and .env
// blocks are the whole story
function stageWithWebTarget() {
  const brand = stageBrand(BASE);
  jetpack.write(path.join(brand, 'targets', 'web', 'package.json'), JSON.stringify({ name: 'web', private: true, dependencies: { '@omega.js/web': '*' } }));
  const framework = path.join(brand, 'node_modules', '@omega.js', 'web');
  jetpack.write(path.join(framework, 'package.json'), JSON.stringify({ name: '@omega.js/web', exports: { './migrate': './migrate.js' } }));
  jetpack.write(path.join(framework, 'migrate.js'), 'module.exports = { migrateTarget: () => ({ due: [], changed: [], errors: [] }) };\n');
  return brand;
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

  // The pass refuses whenever the rename changed nothing, so "renamed in place"
  // is never printed over an untouched file: the helper's no-op is that signal.
  test('renameEnvKey leaves a file with no assignment of the key byte-identical', () => {
    const source = '# OAUTH2_GOOGLE_CLIENT_ID=commented out\nGH_TOKEN="x"\nNOTE="OAUTH2_GOOGLE_CLIENT_ID=inside a value"\n';

    assert.strictEqual(renameEnvKey(source, 'OAUTH2_GOOGLE_CLIENT_ID', 'CONNECTIONS_GOOGLE_CLIENT_ID'), source);
  });
});
