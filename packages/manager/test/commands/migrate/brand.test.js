/**
 * Brand-root `omega migrate`: the retired-key pass over the AUTHORED
 * omega.json5, then every target's own migration in the verb table's order,
 * report by default and `--execute` to convert, ending on the one line naming
 * the breaking-changes register. Held to: comments and formatting survive a
 * removal, a report writes nothing and exits 1 while a step is due, a rerun is
 * byte-identical, `--target=` narrows the walk, a custom target steps aside.
 *
 * Real files on disk, run through the real command. The brand's framework
 * packages are stubs whose `migrate` entry IS the framework's real library.
 */
const { describe, test, mkTmp, ownEnv } = require('@omega.js/devkit/test');

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const JSON5 = require('json5');
const { loadConfig, registryFile, readRegistry } = require('@omega.js/config');

const { stageBrand: stageSource, runMigrate, block } = require('../../lib/migrate-harness.js');

// A converted brand still carrying both retired page maps, the retired redirect
// map and the retired top-level slapform block.
const CONVERTED = `// Fixture Brand — brand-level omega.json5
{
  brand: {
    id: 'fixture-brand',
    name: 'Fixture Brand',
    url: 'https://fixture-brand.test',
  },

  // Contact form provider — carried over from the UJM config.
  slapform: {
    endpoint: 'https://slapform.test/f/abc',
  },

  targets: {
    web: {
      type: 'web',

      // The download page map — one card per platform.
      download: {
        mac: 'https://cdn.fixture-brand.test/mac.dmg',
      },

      extension: { chrome: 'https://chrome.test/abc' }, // store listings

      // Path redirects — the QR short code.
      redirects: [{ from: '/c/:id', to: '/code?id=:id' }],

      imagemin: {}, // keep me
    },
    backend: { type: 'backend' }, // enabled, defaults
  },
}
`;

const PACKAGES = path.join(__dirname, '..', '..', '..', '..');

const stageBrand = (source = CONVERTED) => stageSource(source);

/**
 * Install a stub of a framework at the brand root whose `./migrate` entry is
 * that framework's real migrate library.
 */
function installFramework(brand, name, library) {
  const dir = path.join(brand, 'node_modules', '@omega.js', name);
  jetpack.write(path.join(dir, 'package.json'), JSON.stringify({ name: `@omega.js/${name}`, exports: { './migrate': './migrate.js' } }));
  jetpack.write(path.join(dir, 'migrate.js'), `module.exports = require(${JSON.stringify(path.join(PACKAGES, library))});\n`);
}

// A brand carrying one retired config key, a legacy UJM web target, a
// flat-hooks extension target and a custom target.
const LEGACY_BRAND = `{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },

  // Contact form provider, carried over from the UJM config.
  slapform: { endpoint: 'https://slapform.test/f/abc' },

  targets: { web: { type: 'web' }, extension: { type: 'extension' }, api: { type: 'custom' } },
}
`;

function stageLegacyBrand() {
  const brand = stageBrand(LEGACY_BRAND);
  fs.writeFileSync(path.join(brand, 'package.json'), JSON.stringify({ name: 'fixture-brand', private: true, workspaces: ['targets/*'] }));

  const web = path.join(brand, 'targets', 'web');
  jetpack.write(path.join(web, 'package.json'), JSON.stringify({ name: 'web', private: true, dependencies: { '@omega.js/web': '*' } }));
  jetpack.write(path.join(web, 'src', '_config.yml'), 'title: Fixture Brand\nurl: https://fixture-brand.test\n');
  jetpack.write(path.join(web, 'src', 'pages', 'index.html'), '<h1>{{ page.resolved.meta.title }}</h1>\n');
  jetpack.write(path.join(web, 'Gemfile'), "source 'https://rubygems.org'\n");

  const extension = path.join(brand, 'targets', 'extension');
  jetpack.write(path.join(extension, 'package.json'), JSON.stringify({ name: 'extension', private: true, devDependencies: { '@omega.js/extension': '^1.5.0' } }));
  jetpack.write(path.join(extension, 'hooks', 'build:pre.js'), 'module.exports = async () => {};\n');

  jetpack.write(path.join(brand, 'targets', 'api', 'package.json'), JSON.stringify({ name: 'api', private: true }));

  installFramework(brand, 'web', 'web/src/migrate/index.js');
  installFramework(brand, 'extension', 'extension/src/commands/lib/migrate.js');
  return brand;
}

/** Every file under the brand's config and targets, as path → bytes. */
function snapshot(brand) {
  const files = {};
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else files[path.relative(brand, full)] = fs.readFileSync(full, 'utf8');
    }
  };
  walk(path.join(brand, 'config'));
  walk(path.join(brand, 'targets'));
  return files;
}

const readConfig = (brand) => fs.readFileSync(path.join(brand, 'config', 'omega.json5'), 'utf8');

// ─── Conversion ───────────────────────────────────────────────────────

// A retired row may carry a `convert`: the setting MOVES instead of merely
// vanishing. `translation.exclude` is the first one: the route list says what
// to TRANSLATE now, so each excluded route becomes a negation on top of the
// framework default, written before the old key is deleted, in the same run.
const CARRIES_EXCLUDE = `// Fixture Brand
{
  brand: {
    id: 'fixture-brand',
    name: 'Fixture Brand',
    url: 'https://fixture-brand.test',
  },

  // AI translation, the marketing surface only.
  translation: {
    languages: ['es'],
    exclude: ['docs', '/changelog/'],
  },

  targets: {
    web: { type: 'web' }, // keep me
  },
}
`;

// A brand that STARTED the migration by hand carries both keys: the converted
// old list would silently replace the include list it wrote.
const CARRIES_BOTH = `// Fixture Brand
{
  brand: {
    id: 'fixture-brand',
    name: 'Fixture Brand',
    url: 'https://fixture-brand.test',
  },

  translation: {
    languages: ['es'],
    exclude: ['docs'],
    include: ['**', '!secret/**'],
  },

  targets: {
    web: { type: 'web' }, // keep me
  },
}
`;

// ─── The .env pass: retired env NAMES, never a value ─────────────────────────

const readEnv = (brand, name = '.env') => fs.readFileSync(path.join(brand, name), 'utf8');

// Every value is a marker no report may ever print
const ENV_VALUES = ['gh-value-marker-1', 'oauth-value-marker-2', 'edge-value-marker-3', 'uid-value-marker-4'];
const CARRIES_ENV = `# Brand secrets
GH_TOKEN="${ENV_VALUES[0]}"
OAUTH2_GOOGLE_CLIENT_ID="${ENV_VALUES[1]}"
EDGE_PRODUCT_ID="${ENV_VALUES[2]}"
OMEGA_TEST_USER_UID="${ENV_VALUES[3]}"
`;

// ─── The live brand's leftovers, over a fixture of the same KEYS ─────────────

// Keys a converted brand can still carry: every one has a row, so the report is
// complete. Values are placeholders.
const LIVE_LEFTOVERS = `{
  parent: 'self',
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test', company: 'Fixture Holdings' },
  advertising: { providers: { adsense: { client: 'ca-pub-0000000000000000' } } },
  translation: { languages: ['es'], exclude: ['docs'] },
  adsense: { accountId: 'pub-0000000000000000' },
  download: {
    mac: { universal: 'https://fixture-brand.test/mac' },
    windows: { universal: 'https://fixture-brand.test/win' },
    linux: { debian: 'https://fixture-brand.test/deb', snap: 'https://fixture-brand.test/snap' },
  },
  targets: { web: { type: 'web' } },
}
`;

// A legacy brand whose UJM web target is NOT named `web`, under a root that
// already states the real brand id: the web leg's conversion merges into the
// root config, which wins, and the target keeps no config of its own.
const SITE_BRAND = `{
  // The real brand: every target resolves this id
  brand: { id: 'realbrand', name: 'Real Brand', url: 'https://realbrand.test' },
  targets: { site: { type: 'web' }, api: { type: 'backend' } },
}
`;

function stageSiteBrand() {
  const brand = stageBrand(SITE_BRAND);
  const site = path.join(brand, 'targets', 'site');
  jetpack.write(path.join(site, 'package.json'), JSON.stringify({ name: 'site', private: true, dependencies: { '@omega.js/web': '*' } }));
  jetpack.write(path.join(site, 'src', '_config.yml'), [
    'url: https://sample.test',
    'brand: { id: sample, name: Sample }',
    'socials: { github: sample }',
    'web_manager: { auth: { enabled: true } }',
    '',
  ].join('\n'));
  jetpack.write(path.join(site, 'src', 'pages', 'index.html'), '<h1>Home</h1>\n');
  jetpack.write(path.join(brand, 'targets', 'api', 'package.json'), JSON.stringify({ name: 'api', private: true }));
  installFramework(brand, 'web', 'web/src/migrate/index.js');
  return { brand, site };
}

// A key no row knows is still a key the strict load refuses: the config pass
// lists it by hand in both modes, and it fails the run until it is gone.
const CARRIES_UNKNOWN = `{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  slapform: { endpoint: 'https://slapform.test/f/abc' },
  bogus: { flavor: 'house' },
  targets: { web: { type: 'web', whatever: true }, api: { type: 'custom', port: 8080 } },
}
`;

describe('migrate-command', () => {
  // ─── The sweep ───────────────────────────────────────────────────────────────
  test('migrate --execute: every retired key is deleted from the authored config, one line each', async (t) => {
    const brand = stageBrand();
    const { text, code } = await runMigrate(t, brand, { execute: true });

    const parsed = JSON5.parse(readConfig(brand));
    assert.strictEqual(parsed.targets.web.download, undefined);
    assert.strictEqual(parsed.targets.web.extension, undefined);
    assert.strictEqual(parsed.targets.web.redirects, undefined);
    assert.strictEqual(parsed.slapform, undefined);
    assert.strictEqual(code, undefined, 'a successful migrate exits clean');

    // One line per removed key, each naming what replaced it
    for (const [key, replacement] of [
      ['targets.web.download', 'targets.desktop.releases'],
      ['targets.web.extension', 'targets.extension.listings'],
      ['targets.web.redirects', 'edge.providers.cloudflare.rules.redirect'],
      ['slapform', 'forms.providers.slapform'],
    ]) {
      const line = text.split('\n').find((entry) => entry.includes(key));
      assert.ok(line, `no line for ${key}`);
      assert.ok(line.includes(replacement), `the ${key} line does not name its replacement: ${line}`);
    }
  });

  test('migrate --execute: everything the retired keys sat beside survives, byte for byte', async (t) => {
    const brand = stageBrand();
    await runMigrate(t, brand, { execute: true });
    const written = readConfig(brand);

    assert.ok(written.includes('// Fixture Brand — brand-level omega.json5'));
    assert.ok(written.includes("id: 'fixture-brand',"));
    assert.ok(written.includes('imagemin: {}, // keep me'));
    assert.ok(written.includes("backend: { type: 'backend' }, // enabled, defaults"));
    // The removed keys took their own documentation with them
    assert.ok(!written.includes('The download page map'));
    assert.ok(!written.includes('Contact form provider'));
    assert.ok(!written.includes('store listings'));
    assert.ok(!written.includes('the QR short code'));
    // And the config still loads
    assert.strictEqual(JSON5.parse(written).brand.name, 'Fixture Brand');
  });

  test('migrate --execute: idempotent: the second run removes nothing and rewrites nothing', async (t) => {
    const brand = stageBrand();
    await runMigrate(t, brand, { execute: true });
    const afterFirst = readConfig(brand);

    const { text, code } = await runMigrate(t, brand, { execute: true });
    assert.strictEqual(readConfig(brand), afterFirst, 'the rerun rewrote the file');
    assert.strictEqual(code, undefined);
    assert.match(text, /no retired keys/i);
  });

  test('migrate: a bare run reports the same plan, writes nothing, and exits 1 while a key is due', async (t) => {
    const brand = stageBrand();
    const { text, code } = await runMigrate(t, brand);

    assert.strictEqual(readConfig(brand), CONVERTED, 'a report wrote to the config');
    assert.strictEqual(code, 1, 'a due step is a loud exit, never a quiet green');
    assert.ok(text.includes('targets.web.download'));
    assert.ok(text.includes('slapform'));
  });

  test('migrate --execute: `translation.exclude` is CONVERTED to an include list, then removed', async (t) => {
    const brand = stageBrand(CARRIES_EXCLUDE);
    const { text, code } = await runMigrate(t, brand, { execute: true });

    const parsed = JSON5.parse(readConfig(brand));
    assert.strictEqual(code, undefined);
    assert.deepStrictEqual(parsed.translation.include, ['**', '!docs', '!changelog'], 'each excluded route became a negation');
    assert.strictEqual(parsed.translation.exclude, undefined, 'the retired key is gone');
    assert.deepStrictEqual(parsed.translation.languages, ['es'], 'the rest of the block is untouched');

    // The line says both halves of the move
    const line = text.split('\n').find((entry) => entry.includes('translation.exclude'));
    assert.ok(line, `no line for translation.exclude: ${text}`);
    assert.ok(line.includes('translation.include'), `the line does not name its replacement: ${line}`);
  });

  test('migrate --execute: a conversion never overwrites an authored value, it refuses the row', async (t) => {
    const brand = stageBrand(CARRIES_BOTH);
    const { text, code } = await runMigrate(t, brand, { execute: true });

    const parsed = JSON5.parse(readConfig(brand));
    assert.deepStrictEqual(parsed.translation.include, ['**', '!secret/**'], 'the authored include list was overwritten');
    assert.deepStrictEqual(parsed.translation.exclude, ['docs'], 'the old key went away with the conflict unresolved');
    assert.strictEqual(code, 1, 'a refused row must exit nonzero');

    assert.ok(text.includes('translation.include'), `the refusal does not name the path: ${text}`);
    assert.ok(text.includes('delete one of the two by hand'), `the refusal does not say what to do: ${text}`);
  });

  test('migrate --execute: a conversion preserves the comments around it', async (t) => {
    const brand = stageBrand(CARRIES_EXCLUDE);
    await runMigrate(t, brand, { execute: true });
    const written = readConfig(brand);

    assert.ok(written.includes('// Fixture Brand'));
    assert.ok(written.includes('// AI translation, the marketing surface only.'));
    assert.ok(written.includes("web: { type: 'web' }, // keep me"));
  });

  test('migrate: a bare run prints both halves of a conversion and writes nothing', async (t) => {
    const brand = stageBrand(CARRIES_EXCLUDE);
    const { text } = await runMigrate(t, brand);

    assert.strictEqual(readConfig(brand), CARRIES_EXCLUDE, 'a report wrote to the config');
    assert.ok(text.includes('translation.include'), `the plan names the write: ${text}`);
    assert.ok(text.includes('translation.exclude'), 'and the removal');
  });

  test('migrate --execute: a converted brand rerun is idempotent', async (t) => {
    const brand = stageBrand(CARRIES_EXCLUDE);
    await runMigrate(t, brand, { execute: true });
    const afterFirst = readConfig(brand);

    const { text } = await runMigrate(t, brand, { execute: true });
    assert.strictEqual(readConfig(brand), afterFirst, 'the rerun rewrote the file');
    assert.match(text, /no retired keys/i);
  });

  test('migrate: a clean brand says so, touches nothing, and exits clean', async (t) => {
    const clean = `{\n  brand: { id: 'b', name: 'B', url: 'https://b.test' },\n  targets: { web: { type: 'web' } },\n}\n`;
    const brand = stageBrand(clean);
    const { text, code } = await runMigrate(t, brand);

    assert.strictEqual(readConfig(brand), clean);
    assert.match(text, /no retired keys/i);
    assert.strictEqual(code, undefined);
  });

  test('migrate: a bare run writes no machine registry line, and --execute records the brand', async (t) => {
    const brand = stageBrand(`{\n  brand: { id: 'b', name: 'B', url: 'https://b.test' },\n  targets: { web: { type: 'web' } },\n}\n`);
    const env = ownEnv({ OMEGA_HOME: path.join(mkTmp('mgr-migrate-home-'), 'home') });

    await runMigrate(t, brand, { env });
    assert.strictEqual(fs.existsSync(registryFile({ env })), false, 'a report touches no machine state');

    await runMigrate(t, brand, { env, execute: true });
    const line = readRegistry({ env }).b;
    assert.ok(line, 'the converting run records the brand as every writing verb does');
    assert.strictEqual(fs.realpathSync(line.root), fs.realpathSync(brand));
  });

  test('migrate: a config the loader refuses fails the run in a config load block, even with nothing due', async (t) => {
    // A secret-shaped key under a declared block: no retired row and no undeclared path
    const secret = `{\n  brand: { id: 'b', name: 'B', url: 'https://b.test' },\n  connections: { google: { clientSecret: 'x' } },\n  targets: { web: { type: 'web' } },\n}\n`;
    const brand = stageBrand(secret);

    const refused = await runMigrate(t, brand);
    assert.match(block(refused.text, 'config/omega.json5'), /no retired keys/i, refused.text);
    assert.match(block(refused.text, 'config load'), /error\s+.*Secret-shaped keys in .*connections\.google\.clientSecret/, refused.text);
    assert.strictEqual(refused.code, 1, 'a config the build refuses never reports clean');

    fs.writeFileSync(path.join(brand, 'config', 'omega.json5'), secret.replace("  connections: { google: { clientSecret: 'x' } },\n", ''));
    const clean = await runMigrate(t, brand);
    assert.match(block(clean.text, 'config load'), /✓/, clean.text);
    assert.strictEqual(clean.code, undefined, clean.text);
  });

  test('migrate: a retired config key AND retired env keys are reported by name, never a value, exit 1', async (t) => {
    const brand = stageBrand();
    fs.writeFileSync(path.join(brand, '.env'), CARRIES_ENV);

    const { text, code } = await runMigrate(t, brand);

    assert.strictEqual(code, 1, 'steps are due');
    assert.strictEqual(readEnv(brand), CARRIES_ENV, 'a report wrote to the .env');
    assert.match(block(text, 'config/omega.json5'), /due\s+remove slapform → forms\.providers\.slapform/);

    const env = block(text, '.env');
    assert.match(env, /due\s+rename OAUTH2_GOOGLE_CLIENT_ID → CONNECTIONS_GOOGLE_CLIENT_ID/, text);
    assert.match(env, /due\s+move EDGE_PRODUCT_ID → targets\.<name>\.listings\.edge\.id in config\/omega\.json5 by hand/, text);
    assert.match(env, /due\s+delete OMEGA_TEST_USER_UID by hand: retired outright/, text);
    assert.doesNotMatch(env, /GH_TOKEN/, 'a live key is never mentioned');
    for (const value of ENV_VALUES) assert.ok(!text.includes(value), `the report printed an env value: ${value}`);
  });

  test('migrate --execute: a renamed env key is rewritten in place, value byte-identical, and a rerun is clean', async (t) => {
    const brand = stageBrand();
    const source = `# Brand secrets\nGH_TOKEN="${ENV_VALUES[0]}"\n\n# Connections\nOAUTH2_GOOGLE_CLIENT_ID="${ENV_VALUES[1]}"\nOAUTH2_GOOGLE_CLIENT_SECRET=${ENV_VALUES[2]} # keep me\n`;
    fs.writeFileSync(path.join(brand, '.env'), source);

    const first = await runMigrate(t, brand, { execute: true });

    assert.strictEqual(first.code, undefined, first.text);
    assert.strictEqual(readEnv(brand), source.replace('OAUTH2_GOOGLE_CLIENT_ID=', 'CONNECTIONS_GOOGLE_CLIENT_ID=').replace('OAUTH2_GOOGLE_CLIENT_SECRET=', 'CONNECTIONS_GOOGLE_CLIENT_SECRET='), 'only the two names changed, every other byte kept');
    assert.match(block(first.text, '.env'), /changed\s+renamed OAUTH2_GOOGLE_CLIENT_ID → CONNECTIONS_GOOGLE_CLIENT_ID in place, value untouched/);
    assert.strictEqual(JSON5.parse(readConfig(brand)).slapform, undefined, 'the config converted in the same run');
    for (const value of ENV_VALUES) assert.ok(!first.text.includes(value), `the report printed an env value: ${value}`);

    const second = await runMigrate(t, brand);
    assert.strictEqual(second.code, undefined, second.text);
    assert.match(block(second.text, '.env'), /no retired env keys/);
  });

  test('migrate --execute: an env rename never lands on a name the file already carries, and an overlay is its own block', async (t) => {
    const brand = stageBrand();
    const overlay = `OAUTH2_GOOGLE_CLIENT_ID="${ENV_VALUES[1]}"\nCONNECTIONS_GOOGLE_CLIENT_ID="${ENV_VALUES[3]}"\n`;
    fs.writeFileSync(path.join(brand, '.env'), `GH_TOKEN="${ENV_VALUES[0]}"\n`);
    fs.writeFileSync(path.join(brand, '.env.production'), overlay);

    const { text, code } = await runMigrate(t, brand, { execute: true });

    assert.strictEqual(code, 1, 'a refused rename fails the run');
    assert.strictEqual(readEnv(brand, '.env.production'), overlay, 'the refused file is untouched');
    assert.match(block(text, '.env.production'), /error\s+refused OAUTH2_GOOGLE_CLIENT_ID → CONNECTIONS_GOOGLE_CLIENT_ID/);
    assert.match(block(text, '.env'), /no retired env keys/);
    for (const value of ENV_VALUES) assert.ok(!text.includes(value), `the report printed an env value: ${value}`);
  });

  test('migrate: the live brand\'s leftover keys each report, and --execute leaves a config that loads clean', async (t) => {
    const brand = stageBrand(LIVE_LEFTOVERS);

    const report = await runMigrate(t, brand);
    const config = block(report.text, 'config/omega.json5');
    for (const line of [
      /due\s+remove parent → company\.webhooks/,
      /due\s+remove brand\.company → company\.name/,
      /due\s+move translation\.exclude → translation\.include/,
      /due\s+remove adsense → advertising\.providers\.adsense\.client/,
      /due\s+remove download → targets\.desktop\.releases/,
    ]) {
      assert.match(config, line, report.text);
    }
    assert.strictEqual(report.code, 1);

    await runMigrate(t, brand, { execute: true });
    const { loadConfig } = require('@omega.js/config');
    assert.deepStrictEqual(loadConfig(brand).errors, [], 'the converted brand passes the strict schema');
  });

  test('migrate: outside a brand monorepo it refuses loudly instead of guessing', async (t) => {
    const scratch = mkTmp('mgr-migrate-bare-');
    const { text, code } = await runMigrate(t, scratch);

    assert.strictEqual(code, 1);
    assert.match(text, /brand monorepo/i);
  });

  // ─── The target walk and the register line ─────────────────────────────────
  test('migrate: a bare run reports the config and every target, writes NOTHING, and exits 1', async (t) => {
    const brand = stageLegacyBrand();
    const before = snapshot(brand);

    const { text, code } = await runMigrate(t, brand);

    assert.deepStrictEqual(snapshot(brand), before, 'a report wrote to the brand');
    assert.strictEqual(code, 1, 'steps are due');
    assert.match(block(text, 'config/omega.json5'), /due\s+remove slapform → forms\.providers\.slapform/);
    assert.match(block(text, 'web'), /due\s+convert src\/_config\.yml into the brand root config\/omega\.json5/);
    assert.match(block(text, 'web'), /due\s+remove Gemfile/);
    assert.match(block(text, 'extension'), /due\s+move hooks\/build:pre\.js → hooks\/build\/pre\.js/);
  });

  test('migrate --execute --dry-run: the dry run wins, and the report is a bare run\'s own', async (t) => {
    const brand = stageLegacyBrand();
    const before = snapshot(brand);
    const { text: bare } = await runMigrate(t, brand);

    const { text, code } = await runMigrate(t, brand, { execute: true, dryRun: true });

    assert.deepStrictEqual(snapshot(brand), before);
    assert.strictEqual(code, 1, 'steps are still due');
    assert.match(text, /--dry-run/, 'the header says why nothing was converted');
    const body = (report) => report.trim().split('\n').slice(1);
    assert.deepStrictEqual(body(text), body(bare));
  });

  test('migrate: an extension hook move whose nested file exists is refused in both modes, and the run exits 1', async (t) => {
    const brand = stageLegacyBrand();
    const hooks = path.join(brand, 'targets', 'extension', 'hooks');
    jetpack.write(path.join(hooks, 'build', 'pre.js'), 'export default async () => "nested";\n');
    jetpack.write(path.join(hooks, 'middleware:request.js'), 'module.exports = async () => "request";\n');
    const refusal = 'error   refused hooks/build:pre.js → hooks/build/pre.js: hooks/build/pre.js is already there; compare the two, keep one by hand, then run `omega migrate --execute` again';

    const report = await runMigrate(t, brand);
    assert.ok(block(report.text, 'extension').includes(refusal), report.text);
    assert.strictEqual(report.code, 1);

    const executed = await runMigrate(t, brand, { execute: true });
    assert.ok(block(executed.text, 'extension').includes(refusal), executed.text);
    assert.strictEqual(fs.readFileSync(path.join(hooks, 'build:pre.js'), 'utf8'), 'module.exports = async () => {};\n');
    assert.strictEqual(fs.readFileSync(path.join(hooks, 'build', 'pre.js'), 'utf8'), 'export default async () => "nested";\n');
    assert.strictEqual(fs.readFileSync(path.join(hooks, 'middleware', 'request.js'), 'utf8'), 'module.exports = async () => "request";\n', 'the other move still ran');
    assert.strictEqual(executed.code, 1);
  });

  test('migrate --execute: converts the config and every target in one run, then a rerun reports nothing', async (t) => {
    const brand = stageLegacyBrand();

    const first = await runMigrate(t, brand, { execute: true });

    assert.strictEqual(first.code, undefined, `a clean conversion exits 0:\n${first.text}`);
    assert.strictEqual(JSON5.parse(readConfig(brand)).slapform, undefined, 'the retired key is gone');
    assert.match(block(first.text, 'web'), /changed\s+converted src\/_config\.yml into the brand root config\/omega\.json5/, 'the web target converted');
    assert.ok(!fs.existsSync(path.join(brand, 'targets', 'web', 'config', 'omega.json5')), 'into the brand root, never a config of its own');
    assert.ok(!fs.existsSync(path.join(brand, 'targets', 'web', 'Gemfile')), 'and its legacy files went');
    assert.ok(fs.existsSync(path.join(brand, 'targets', 'extension', 'hooks', 'build', 'pre.js')), 'the extension hook moved');
    assert.match(block(first.text, 'extension'), /changed\s+moved hooks\/build:pre\.js → hooks\/build\/pre\.js/);

    const second = await runMigrate(t, brand, { execute: true });
    assert.strictEqual(second.code, undefined, second.text);
    assert.doesNotMatch(second.text, /^\s+(due|changed|error)\s/m, `the rerun has nothing to report:\n${second.text}`);

    const report = await runMigrate(t, brand);
    assert.strictEqual(report.code, undefined, `a converted brand reports clean:\n${report.text}`);
  });

  test('migrate --target=web: narrows the walk to that target, the config pass still first', async (t) => {
    const brand = stageLegacyBrand();

    const { text } = await runMigrate(t, brand, { target: 'web' });

    assert.notStrictEqual(block(text, 'config/omega.json5'), null, 'the brand config is always converted first');
    assert.notStrictEqual(block(text, 'web'), null, 'the picked target runs');
    assert.strictEqual(block(text, 'extension'), null, 'an unpicked target never runs');
    assert.strictEqual(block(text, 'api'), null);
  });

  test('migrate: the report ends with ONE line naming the breaking-changes register', async (t) => {
    const brand = stageLegacyBrand();

    const { text } = await runMigrate(t, brand);
    const last = text.trimEnd().split('\n').pop();

    const register = path.join(fs.realpathSync(path.join(__dirname, '..', '..', '..')), 'docs', 'shared', 'breaking-changes.md');
    assert.ok(last.includes(register), `the last line names the installed manager's register: ${last}`);
  });

  test('migrate: a custom target steps aside with its line', async (t) => {
    const brand = stageLegacyBrand();

    const { text } = await runMigrate(t, brand);

    assert.match(block(text, 'api'), /skip\s+a custom target has no framework migration/);
  });

  test('migrate --execute: a leg that throws is that target\'s error line, and the walk goes on', async (t) => {
    const brand = stageLegacyBrand();
    // Unparseable YAML: the web leg throws while it reads the legacy config
    fs.writeFileSync(path.join(brand, 'targets', 'web', 'src', '_config.yml'), 'title: [unclosed\n  url: : :\n');

    const { text, code } = await runMigrate(t, brand, { execute: true });

    assert.strictEqual(code, 1, 'a failed leg is a failed run');
    assert.match(block(text, 'web'), /error\s+@omega\.js\/web migrate failed: /, text);
    assert.match(block(text, 'extension'), /changed\s+moved hooks\/build:pre\.js → hooks\/build\/pre\.js/, 'the later target still ran');
    assert.match(text.trimEnd().split('\n').pop(), /docs\/shared\/breaking-changes\.md/, 'and the report still ends on the register line');
  });

  test('migrate: a retired key is reported once, by the config pass, never again as a web error', async (t) => {
    const brand = stageLegacyBrand();
    // An already-converted web target: no legacy configs left, nothing to rewrite
    const web = path.join(brand, 'targets', 'web');
    fs.rmSync(path.join(web, 'src', '_config.yml'));
    fs.rmSync(path.join(web, 'Gemfile'));
    jetpack.write(path.join(web, 'src', 'pages', 'index.html'), '<h1>Home</h1>\n');

    const { text, code } = await runMigrate(t, brand, { target: 'web' });

    assert.strictEqual(code, 1, 'the retired key is due');
    assert.strictEqual((text.match(/^\s+due\s/gm) || []).length, 1, text);
    assert.doesNotMatch(block(text, 'web'), /^\s+error\s/m, text);
    assert.match(block(text, 'config load'), /error\s+brand: config\.slapform\.endpoint is not a key the schema declares/, 'the loader refuses it until it converts');
  });

  test('migrate --execute: the web leg merges into the brand root, so every target resolves one brand id', async (t) => {
    const { brand, site } = stageSiteBrand();

    const report = await runMigrate(t, brand, { target: 'site' });
    assert.match(block(report.text, 'site'), /due\s+keep brand\.id = "realbrand" in the brand root config\/omega\.json5 over "sample"/, report.text);
    assert.match(block(report.text, 'site'), /due\s+add targets\.site\.client to the brand root config\/omega\.json5/, report.text);

    const { text, code } = await runMigrate(t, brand, { execute: true, target: 'site' });

    assert.strictEqual(code, undefined, `a clean conversion exits 0:\n${text}`);
    assert.ok(!fs.existsSync(path.join(site, 'config', 'omega.json5')), 'no target-level config');
    const web = loadConfig(site, 'web');
    assert.deepStrictEqual(web.errors, [], 'the site target loads clean');
    assert.strictEqual(web.config.brand.id, 'realbrand');
    assert.strictEqual(loadConfig(path.join(brand, 'targets', 'api'), 'backend').config.brand.id, 'realbrand', 'the same id the backend resolves');
    assert.strictEqual(web.config.client.auth.enabled, true, 'the web-only sections reach the site target');
    assert.deepStrictEqual(Object.keys(web.config.targets).sort(), ['api', 'site'], 'no phantom web target');
  });

  test('migrate --execute: a root the web leg merged into is judged again, one line per finding, never twice', async (t) => {
    const { brand } = stageSiteBrand();
    fs.writeFileSync(path.join(brand, 'config', 'omega.json5'), SITE_BRAND.replace("  targets:", "  bogus: { flavor: 'house' },\n  targets:"));

    const { text, code } = await runMigrate(t, brand, { execute: true, target: 'site' });

    assert.strictEqual(code, 1, 'a key the schema refuses still fails the run');
    assert.ok(JSON5.parse(readConfig(brand)).targets.site.client, 'the leg merged into the root');
    assert.strictEqual((block(text, 'config/omega.json5').match(/config\.bogus\.flavor is not a key/g) || []).length, 1, text);
  });

  test('migrate --execute: a hand-written target-level config survives byte for byte and overrides for its target alone', async (t) => {
    const { brand, site } = stageSiteBrand();
    const ownFile = path.join(site, 'config', 'omega.json5');
    const own = "{\n  // Overrides the brand layer for this app only\n  brand: { url: 'https://site-only.test' },\n  socials: { twitter: 'site-handle' },\n}\n";
    jetpack.write(ownFile, own);

    const { text, code } = await runMigrate(t, brand, { execute: true, target: 'site' });

    assert.strictEqual(code, undefined, text);
    assert.strictEqual(fs.readFileSync(ownFile, 'utf8'), own, 'the override layer is never touched');
    assert.strictEqual(JSON5.parse(readConfig(brand)).socials.github, 'sample', 'the conversion still lands in the root');
    const web = loadConfig(site, 'web').config;
    const backend = loadConfig(path.join(brand, 'targets', 'api'), 'backend').config;
    assert.strictEqual(web.socials.twitter, 'site-handle', 'it still overrides for site');
    assert.strictEqual(web.brand.url, 'https://site-only.test');
    assert.strictEqual(backend.socials.twitter, undefined, 'the backend never sees the site override');
    assert.strictEqual(backend.brand.url, 'https://realbrand.test');
  });

  test('migrate: an undeclared key no row covers is a by-hand line in both modes, and fails the run until removed', async (t) => {
    const brand = stageBrand(CARRIES_UNKNOWN);
    const byHand = [/due\s+config\.bogus\.flavor is not a key the schema declares; remove it by hand/, /due\s+config\.targets\.web\.whatever is not a key the schema declares; remove it by hand/];

    const report = await runMigrate(t, brand);
    const planned = block(report.text, 'config/omega.json5');
    for (const line of byHand) assert.match(planned, line, report.text);
    assert.doesNotMatch(planned, /config\.slapform/, 'a key its row covers is that row\'s line only');
    assert.doesNotMatch(planned, /port/, 'a custom target\'s keys are its own');
    assert.strictEqual(report.code, 1);

    const converted = await runMigrate(t, brand, { execute: true });
    const residue = block(converted.text, 'config/omega.json5');
    assert.match(residue, /changed\s+removed slapform/, 'the row still converts');
    for (const line of byHand) assert.match(residue, line, converted.text);
    assert.strictEqual(JSON5.parse(readConfig(brand)).bogus.flavor, 'house', 'a by-hand key is never deleted for you');
    assert.strictEqual(converted.code, 1, 'the residue still fails the brand\'s load, so it fails the run');
  });

  test('migrate --target=nope: refuses before anything is written', async (t) => {
    const brand = stageLegacyBrand();
    const before = snapshot(brand);

    await assert.rejects(runMigrate(t, brand, { target: 'nope', execute: true }), (error) => {
      assert.strictEqual(error.refusal, true);
      assert.match(error.message, /Unknown --target token "nope"/);
      return true;
    });
    assert.deepStrictEqual(snapshot(brand), before, 'a refused run wrote to the brand');
  });

  test('migrate --execute: a target whose framework has no migrate entry exits 1', async (t) => {
    const brand = stageLegacyBrand();
    fs.writeFileSync(path.join(brand, 'config', 'omega.json5'), LEGACY_BRAND.replace("api: { type: 'custom' }", "api: { type: 'custom' }, desktop: { type: 'desktop' }"));
    jetpack.write(path.join(brand, 'targets', 'desktop', 'package.json'), JSON.stringify({ name: 'desktop', private: true, dependencies: { '@omega.js/desktop': '*' } }));
    jetpack.write(path.join(brand, 'node_modules', '@omega.js', 'desktop', 'package.json'), JSON.stringify({ name: '@omega.js/desktop', exports: { './cli': './cli.js' } }));

    const { text, code } = await runMigrate(t, brand, { execute: true });

    assert.match(block(text, 'desktop'), /error\s+@omega\.js\/desktop exposes no migrate entry \(update it\)/, text);
    assert.strictEqual(code, 1);
  });

  test('migrate: a framework whose migrate entry has no migrateTarget is one clear error line', async (t) => {
    const brand = stageLegacyBrand();
    // An older framework: the subpath exists, the one export every leg answers with does not
    jetpack.write(path.join(brand, 'node_modules', '@omega.js', 'extension', 'migrate.js'), 'module.exports = { runMigration() {} };\n');

    const { text, code } = await runMigrate(t, brand, { execute: true });

    assert.match(block(text, 'extension'), /error\s+@omega\.js\/extension exposes a migrate entry without migrateTarget \(update it\)/, text);
    assert.doesNotMatch(text, /is not a function/);
    assert.strictEqual(code, 1);
  });

  test('migrate --execute: by-hand steps left due never fail the run', async (t) => {
    const brand = stageLegacyBrand();
    jetpack.write(path.join(brand, 'targets', 'web', 'src', '_layouts', 'post.html'), '{% post_url 2020-01-01-x %}\n');

    const { text, code } = await runMigrate(t, brand, { execute: true });

    assert.match(block(text, 'web'), /due\s+src\/_layouts\/post\.html:1: Jekyll-only tag/, text);
    assert.strictEqual(code, undefined, 'only a refusal fails an --execute run');
  });
});

// ─── The retired platform keys move with their settings ──────────────────────

const CARRIES_WIN = `// Fixture Brand
{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  targets: {
    // The desktop app
    desktop: {
      type: 'desktop',
      platforms: {
        win: { signing: { strategy: 'cloud' } },
      },
    },
  },
}
`;

// A brand whose desktop target runs the desktop framework's real migrate leg
function stageDesktopBrand(source = CARRIES_WIN) {
  const brand = stageBrand(source);
  jetpack.write(path.join(brand, 'targets', 'desktop', 'package.json'), JSON.stringify({ name: 'desktop', private: true, dependencies: { '@omega.js/desktop': '*' } }));
  installFramework(brand, 'desktop', 'desktop/src/commands/lib/migrate.js');
  return brand;
}

// The desktop target's own config/omega.json5, holding <snap> as platforms.linux.snap
function stageSnap(snap) {
  const brand = stageDesktopBrand(CARRIES_WIN.replace("win: { signing: { strategy: 'cloud' } },", ''));
  const file = path.join(brand, 'targets', 'desktop', 'config', 'omega.json5');
  jetpack.write(file, `{\n  // Linux formats\n  platforms: { linux: { snap: ${snap} } },\n}\n`);
  return file;
}

describe('migrate-platforms', () => {
  test('migrate: a bare run names the Windows block\'s move with its settings, writes nothing and exits 1', async (t) => {
    const brand = stageDesktopBrand();

    const { text, code } = await runMigrate(t, brand);

    assert.ok(block(text, 'config/omega.json5').includes('due     move targets.desktop.platforms.win → targets.desktop.platforms.windows = {"signing":{"strategy":"cloud"}}'), text);
    assert.strictEqual(readConfig(brand), CARRIES_WIN);
    assert.strictEqual(code, 1);
  });

  test('migrate --execute: platforms.win moves to platforms.windows, comments kept, and a rerun is byte-identical', async (t) => {
    const brand = stageDesktopBrand();

    const first = await runMigrate(t, brand, { execute: true });
    const written = readConfig(brand);
    assert.deepStrictEqual(JSON5.parse(written).targets.desktop.platforms, { windows: { signing: { strategy: 'cloud' } } }, first.text);
    assert.ok(written.startsWith("// Fixture Brand\n{\n  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },\n  targets: {\n    // The desktop app\n"), written);

    await runMigrate(t, brand, { execute: true });
    assert.strictEqual(readConfig(brand), written, 'the rerun rewrote the file');
  });

  test('migrate --execute: a different platforms.windows beside platforms.win refuses the row, both kept', async (t) => {
    const both = CARRIES_WIN.replace("win: { signing: { strategy: 'cloud' } },", "win: { signing: { strategy: 'cloud' } },\n        windows: { signing: { strategy: 'self-hosted' } },");
    const brand = stageDesktopBrand(both);

    const { text, code } = await runMigrate(t, brand, { execute: true });

    assert.match(block(text, 'config/omega.json5'), /error\s+refused targets\.desktop\.platforms\.win → targets\.desktop\.platforms\.windows: /, text);
    assert.strictEqual(readConfig(brand), both);
    assert.strictEqual(code, 1);
  });

  test('migrate --execute: platforms.win in an environment overlay is converted in place', async (t) => {
    const brand = stageDesktopBrand(CARRIES_WIN.replace("win: { signing: { strategy: 'cloud' } },", ''));
    const overlay = path.join(brand, 'config', 'omega.production.json5');
    jetpack.write(overlay, "{\n  targets: { desktop: { platforms: { win: { signing: { strategy: 'cloud' } } } } },\n}\n");

    const { text } = await runMigrate(t, brand, { execute: true });

    assert.deepStrictEqual(JSON5.parse(fs.readFileSync(overlay, 'utf8')).targets.desktop.platforms, { windows: { signing: { strategy: 'cloud' } } }, text);
  });

  test('migrate --execute: a desktop target\'s own platforms.linux.snap moves inside formats, its enabled flag gone', async (t) => {
    const file = stageSnap("{ enabled: true, confinement: 'strict' }");
    const brand = path.resolve(file, '..', '..', '..', '..');

    const { text } = await runMigrate(t, brand, { execute: true });

    const written = fs.readFileSync(file, 'utf8');
    assert.deepStrictEqual(JSON5.parse(written).platforms.linux, { formats: { snap: { confinement: 'strict' } } }, text);
    assert.ok(written.includes('// Linux formats'), 'its comments survive');
  });

  test('migrate --execute: a snap that is off, by `false` or `enabled: false`, lands as `false`; `true` as {}', async (t) => {
    for (const [snap, expected] of [["{ enabled: false, grade: 'stable' }", false], ['false', false], ['true', {}]]) {
      const file = stageSnap(snap);

      const { text } = await runMigrate(t, path.resolve(file, '..', '..', '..', '..'), { execute: true });

      assert.deepStrictEqual(JSON5.parse(fs.readFileSync(file, 'utf8')).platforms.linux, { formats: { snap: expected } }, `${snap}: ${text}`);
    }
  });

  test('migrate --execute: a snap that is neither an object nor a boolean is refused, and the key stays', async (t) => {
    const file = stageSnap("'yes'");
    const source = fs.readFileSync(file, 'utf8');

    const { text, code } = await runMigrate(t, path.resolve(file, '..', '..', '..', '..'), { execute: true });

    assert.ok(block(text, 'targets/desktop/config/omega.json5').includes('refused platforms.linux.snap: platforms.linux.snap is neither an object nor a boolean; write platforms.linux.formats.snap by hand'), text);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), source);
    assert.strictEqual(code, 1);
  });

  test('migrate --execute: a converted value inside a list item lands in its own item', async (t) => {
    const brand = stageBrand(`{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  seo: { github: { content: [{ name: 'first-tool', owner: 'First-Org' }, { name: 'second-tool', org: 'Second-Org' }] } },
  payment: { products: [{ id: 'kit', type: 'one-time', prices: { amount: 9.99 } }] },
}
`);

    const { text } = await runMigrate(t, brand, { execute: true });

    const parsed = JSON5.parse(readConfig(brand));
    assert.deepStrictEqual(parsed.seo.github.content, [{ name: 'first-tool', owner: 'First-Org' }, { name: 'second-tool', owner: 'Second-Org' }], text);
    assert.deepStrictEqual(parsed.payment.products[0].unitAmount, { once: 999 }, text);
  });
});

// ─── Values that land unchanged move, and emptied blocks go ──────────────────

const REPO_BLOCK = `// Fixture Brand
{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },

  // Where the source lives
  repo: {
    providers: {
      github: {
        org: 'acme-org', // the GitHub org
        repo: 'acme-omega',
        shared: true,
        private: true,
      },
    },
  },

  targets: { web: { type: 'web' } }, // keep me
}
`;

// The REPO_BLOCK brand with its old block's org line replaced by <line>
const repoBrand = (line) => REPO_BLOCK.replace("org: 'acme-org', // the GitHub org", line);

// The lines of the config block that name a by-hand step
const byHand = (text) => block(text, 'config/omega.json5').split('\n').filter((line) => line.includes('by hand') && !line.includes('refused'));

describe('migrate-moves', () => {
  test('migrate --execute: the old repo block becomes repo.owner, the block and its emptied parent go, every other byte kept', async (t) => {
    const brand = stageBrand(REPO_BLOCK);

    const { text, code } = await runMigrate(t, brand, { execute: true });

    const written = readConfig(brand);
    assert.deepStrictEqual(JSON5.parse(written).repo, { owner: 'acme-org' }, text);
    const lines = block(text, 'config/omega.json5');
    assert.ok(lines.includes('moved repo.providers.github → repo.owner = "acme-org"'), text);
    assert.ok(lines.includes('removed repo.providers: left empty by the lines above'), text);
    assert.ok(!written.includes('the GitHub org'), 'the comment beside org went with the block');
    assert.ok(written.startsWith(REPO_BLOCK.slice(0, REPO_BLOCK.indexOf('  repo: {'))), written);
    assert.ok(written.endsWith(REPO_BLOCK.slice(REPO_BLOCK.indexOf('\n  targets:'))), written);
    assert.deepStrictEqual(byHand(text), [], text);
    assert.strictEqual(code, undefined, text);
  });

  test('migrate: a bare run prints the repo block\'s move, its other keys\' lines and the emptied parent, and writes nothing', async (t) => {
    const brand = stageBrand(REPO_BLOCK);

    const { text, code } = await runMigrate(t, brand);

    const lines = block(text, 'config/omega.json5');
    assert.ok(lines.includes('move repo.providers.github → repo.owner = "acme-org"'), text);
    for (const key of ['repo', 'shared', 'private']) assert.ok(lines.includes(`remove repo.providers.github.${key} → `), `${key}: ${text}`);
    assert.ok(lines.includes('remove repo.providers: left empty by the lines above'), text);
    assert.strictEqual(readConfig(brand), REPO_BLOCK);
    assert.strictEqual(code, 1);
  });

  test('migrate --execute: a converted repo block reruns byte-identical', async (t) => {
    const brand = stageBrand(REPO_BLOCK);
    await runMigrate(t, brand, { execute: true });
    const written = readConfig(brand);

    await runMigrate(t, brand, { execute: true });
    assert.strictEqual(readConfig(brand), written);
  });

  test('migrate --execute: a repo block that says enabled: false is refused whole, every key kept, on every run', async (t) => {
    const source = repoBrand("org: 'acme-org',\n        enabled: false,");
    const brand = stageBrand(source);

    for (const run of [1, 2]) {
      const { text, code } = await runMigrate(t, brand, { execute: true });
      assert.ok(block(text, 'config/omega.json5').includes("refused repo.providers.github: the block says enabled: false, and the repo block's presence is the switch now: delete the whole repo block by hand to keep the repo service off"), `run ${run}: ${text}`);
      assert.strictEqual(readConfig(brand), source, `run ${run}`);
      assert.strictEqual(code, 1, `run ${run}`);
    }
  });

  test('migrate --execute: a repo block with no org is refused, and it stays', async (t) => {
    const source = repoBrand('');
    const brand = stageBrand(source);

    const { text, code } = await runMigrate(t, brand, { execute: true });

    assert.ok(block(text, 'config/omega.json5').includes('refused repo.providers.github: no org to move: write repo.owner by hand'), text);
    assert.strictEqual(readConfig(brand), source);
    assert.strictEqual(code, 1);
  });

  test('migrate --execute: the repo block beside a different repo.owner is refused, both kept', async (t) => {
    const source = REPO_BLOCK.replace('  repo: {\n', "  repo: {\n    owner: 'other-org',\n");
    const brand = stageBrand(source);

    const { text, code } = await runMigrate(t, brand, { execute: true });

    assert.match(block(text, 'config/omega.json5'), /refused repo\.providers\.github → repo\.owner: repo\.owner is already authored here/, text);
    assert.strictEqual(readConfig(brand), source);
    assert.strictEqual(code, 1);
  });

  test('migrate --execute: two old keys moving different values to one key are both refused, each naming the other', async (t) => {
    const source = "{\n  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },\n  repo: { org: 'a', providers: { github: { org: 'b' } } },\n  targets: { web: { type: 'web' } },\n}\n";
    const brand = stageBrand(source);

    const { text, code } = await runMigrate(t, brand, { execute: true });

    const lines = block(text, 'config/omega.json5');
    const again = 'keep one of the two by hand, then run `omega migrate --execute` again';
    assert.ok(lines.includes(`refused repo.org → repo.owner: repo.providers.github in this file moves a different value to repo.owner; ${again}`), text);
    assert.ok(lines.includes(`refused repo.providers.github → repo.owner: repo.org in this file moves a different value to repo.owner; ${again}`), text);
    assert.strictEqual(readConfig(brand), source);
    assert.strictEqual(code, 1);
  });

  test('migrate --execute: two old keys moving one value to one key write it once, and both go', async (t) => {
    const brand = stageBrand("{\n  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },\n  repo: { org: 'a', providers: { github: { org: 'a' } } },\n  targets: { web: { type: 'web' } },\n}\n");

    const { text, code } = await runMigrate(t, brand, { execute: true });

    assert.deepStrictEqual(JSON5.parse(readConfig(brand)).repo, { owner: 'a' }, text);
    assert.strictEqual(code, undefined, text);
  });

  test('migrate --execute: a github block whose every key is removed goes whole, with no by-hand line', async (t) => {
    const brand = stageBrand("{\n  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },\n  targets: { web: { type: 'web' } },\n  github: { user: 'acme', website: 'https://github.com/acme/acme-site' },\n}\n");

    const { text, code } = await runMigrate(t, brand, { execute: true });

    assert.strictEqual(JSON5.parse(readConfig(brand)).github, undefined, text);
    assert.ok(block(text, 'config/omega.json5').includes('removed github: left empty by the lines above'), text);
    assert.deepStrictEqual(byHand(text), [], text);
    assert.strictEqual(code, undefined, text);
  });

  test('migrate --execute: an emptied block the schema declares stays: releases: {} is the download links\' switch', async (t) => {
    const brand = stageBrand("{\n  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },\n  targets: { web: { type: 'web' }, desktop: { type: 'desktop', releases: { owner: 'x', repo: 'y' } } },\n}\n");

    const { text } = await runMigrate(t, brand, { execute: true });

    assert.deepStrictEqual(JSON5.parse(readConfig(brand)).targets.desktop.releases, {}, text);
  });

  test('migrate --execute: an empty undeclared block the brand wrote itself stays a by-hand line', async (t) => {
    const source = "{\n  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },\n  targets: { web: { type: 'web' } },\n  github: { user: 'acme' },\n  bogus: {},\n}\n";
    const brand = stageBrand(source);

    const { text, code } = await runMigrate(t, brand, { execute: true });

    const parsed = JSON5.parse(readConfig(brand));
    assert.deepStrictEqual(parsed.bogus, {}, text);
    assert.strictEqual(parsed.github, undefined, text);
    assert.deepStrictEqual(byHand(text), ['  due     config.bogus is not a key the schema declares; remove it by hand'], text);
    assert.strictEqual(code, 1);
  });

  test('migrate --execute: the settings a provider block reads move into it unchanged, a web entry\'s DSN inside that entry', async (t) => {
    const brand = stageBrand(`{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  monitoring: { dsn: 'https://k@sentry.test/1', environment: 'production' },
  marketing: { campaigns: { listId: 'lst_1' }, newsletter: { publicationId: 'pub_1' } },
  devlog: { orgs: ['acme'], lookbackDays: 7 },
  targets: { web: { type: 'web', currency: 'EUR', monitoring: { dsn: 'https://w@sentry.test/2' } } },
}
`);

    const { text } = await runMigrate(t, brand, { execute: true });

    const parsed = JSON5.parse(readConfig(brand));
    assert.deepStrictEqual(parsed.monitoring, { providers: { sentry: { dsn: 'https://k@sentry.test/1', environment: 'production' } } }, text);
    assert.deepStrictEqual(parsed.marketing, { campaigns: { providers: { sendgrid: { listId: 'lst_1' } } }, newsletter: { providers: { beehiiv: { publicationId: 'pub_1' } } } }, text);
    assert.deepStrictEqual(parsed.devlog, { providers: { ghostii: { orgs: ['acme'], lookbackDays: 7 } } }, text);
    assert.strictEqual(parsed.payment.currency, 'EUR', text);
    assert.deepStrictEqual(parsed.targets.web, { type: 'web', monitoring: { providers: { sentry: { dsn: 'https://w@sentry.test/2' } } } }, text);
  });

  test('migrate --execute: a noindex site stays noindex in its web entry, and the payment processors become its providers', async (t) => {
    const brand = stageBrand(`{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  payment: { processors: { stripe: { publishableKey: 'pk_test_x' } } },
  seo: { index: false },
  targets: { site: { type: 'web' } },
}
`);

    const { text } = await runMigrate(t, brand, { execute: true });

    const parsed = JSON5.parse(readConfig(brand));
    assert.deepStrictEqual(parsed.targets.site, { type: 'web', meta: { index: false } }, text);
    assert.strictEqual(parsed.seo?.index, undefined, text);
    assert.deepStrictEqual(parsed.payment, { providers: { stripe: { publishableKey: 'pk_test_x' } } }, text);
  });
});
