/**
 * The layered override map — `omega customize --list` and the
 * single-file `omega customize <path>`.
 *
 * The map is the build's own resolution read back out (src/overrides.js runs
 * the SAME resolveThemeLayers chains the engine and the asset pipeline do), so
 * these tests assert against the REAL packaged theme/core content rather than a
 * fixture layer stack — a map that disagreed with the shipped layers would be
 * the bug. The consumer side is a temp tree (the clean.test.js pattern): the
 * verbs read process.cwd() through consumerPaths.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {
  describe, test, mkTmp, writeTree, captureWrites, escapeRegex, run, verbEnv,
} = require('@omega.js/web/test');

const customize = require('../../dist/commands/customize.js');
const { buildAssets } = require('../../dist/assets.js');
const { buildOverrideMap, materializeOverride } = require('../../dist/overrides.js');

const BASE_FOOTER = 'src/_includes/frontend/sections/footer.html';
const MAIN_SHEET = 'src/assets/css/main.scss';
const { webTarget, CORE_DIR, THEMES_DIR, BASE_THEME, CLIENT_ENTRY, CLI_RUN } = require('../lib/web-target.js');

/** A consumer tree with a valid config; `extra` seeds files under the root. */
function consumer({ theme = 'classy', extra = {} } = {}) {
  return writeTree({
    'config/omega.json5': JSON.stringify({
      brand: { id: 'fixture', name: 'Fixture' },
      url: 'https://fixture.example.com',
      theme: { id: theme },
      targets: { web: { type: 'web' } },
    }),
    'package.json': '{}',
    'src/pages/.keep': '',
    ...extra,
  }, 'omega-web-overrides-');
}

/** The map for a consumer tree. */
function mapFor(root, theme = 'classy') {
  return buildOverrideMap({ consumerDir: path.join(root, 'src'), siteData: { theme: { id: theme } } });
}

/** Run the real command with cwd on the consumer, capturing its lines. */
async function runIn(t, root, options = {}) {
  const previous = process.cwd();
  const captured = captureWrites(t);
  process.chdir(root);
  try {
    await customize({ _: ['customize'], ...options });
  } finally {
    captured.stop();
    process.chdir(previous);
  }
  return captured.stdout.join('');
}

/** Run the real CLI file in the consumer on one argument it refuses: its whole output and its exit code. */
const refusedIn = (root, typed) => run(process.execPath, [CLI_RUN, 'customize', typed], { cwd: root, env: verbEnv({ NO_COLOR: '1' }) });

// ─── The map builder ─────────────────────────────────────────────────────────

/**
 * Compile a consumer's css the way the build does (assets.js layer roots),
 * returning every emitted stylesheet's text. `only: 'css'` skips esbuild.
 */
async function compileCss(root) {
  const out = mkTmp('omega-web-overrides-css-');

  const classy = path.join(THEMES_DIR, 'classy');
  const base = BASE_THEME;
  await buildAssets({
    layers: [path.join(root, 'src', 'assets'), classy, base, CORE_DIR],
    themeRoots: [classy, base],
    sectionRoots: [path.join(root, 'src'), classy, base],
    themesDir: THEMES_DIR,
    coreDir: CORE_DIR,
    outDir: out,
    clientEntry: CLIENT_ENTRY,
    only: 'css',
  });

  const cssDir = path.join(out, 'assets', 'css');
  return fs.readdirSync(cssDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => fs.readFileSync(path.join(entry.parentPath, entry.name), 'utf8'))
    .join('\n');
}

describe('overrides', () => {
  test('the map covers every shadowable lane: sections, includes, css, pages', () => {
    const entries = mapFor(consumer());
    const kinds = new Set(entries.map((entry) => entry.kind));

    assert.deepStrictEqual([...kinds].sort(), ['css', 'include', 'page', 'section'], 'all four lanes are listed');
    assert.ok(entries.some((entry) => entry.path === BASE_FOOTER), 'the theme footer include is shadowable');
    assert.ok(entries.some((entry) => entry.kind === 'section' && /^src\/_sections\/.*\/section\.html$/.test(entry.path)), 'section markup is listed by its entry path');
    assert.ok(entries.every((entry) => entry.kind !== 'css' || entry.path.startsWith('src/assets/css/')), 'css paths carry the consumer asset-layer prefix');
  });

  test('every non-page path is the path that shadows it, relative to the target root', () => {
    const root = consumer();
    const entries = mapFor(root).filter((entry) => entry.kind !== 'page');

    for (const entry of entries) {
      assert.strictEqual(entry.target, path.join(root, entry.path), `${entry.path} lands where the map says`);
      assert.ok(fs.existsSync(entry.source), `${entry.path} names a real source file`);
    }
  });

  test('owning layers are the build\'s own chain: framework core, theme layers, consumer', () => {
    const entries = mapFor(consumer());
    const footer = entries.find((entry) => entry.path === BASE_FOOTER);
    const layers = new Set(entries.map((entry) => entry.layer));

    assert.strictEqual(footer.layer, 'theme:base', 'the footer comes from the base layer');
    assert.strictEqual(footer.shadowed, false, 'a bare consumer shadows nothing');
    assert.ok(layers.has('framework'), 'the core layer owns files too');
    assert.ok([...layers].every((layer) => layer === 'framework' || layer === 'consumer' || layer.startsWith('theme:')), 'no other layer label exists');
  });

  test('the active theme decides the winner: newsflash beats classy where it owns the file', () => {
    const root = consumer({ theme: 'newsflash' });
    const entries = mapFor(root, 'newsflash');
    const winners = new Map(entries.map((entry) => [entry.path, entry]));

    const themed = entries.filter((entry) => entry.layer === 'theme:newsflash');
    assert.ok(themed.length, 'the active theme owns files in the map');
    for (const entry of themed) {
      assert.ok(entry.source.includes(path.join('themes', 'newsflash')), `${entry.path} resolves to the active theme's copy`);
    }
    assert.strictEqual(winners.get(BASE_FOOTER).layer, 'theme:base', 'what newsflash does not own still flows from the base layer');
  });

  test('a consumer file shadows its layer: the map says so and points at the file it hides', () => {
    const root = consumer({ extra: { [BASE_FOOTER]: '<footer>mine</footer>' } });
    const footer = mapFor(root).find((entry) => entry.path === BASE_FOOTER);

    assert.strictEqual(footer.layer, 'consumer', 'the consumer copy wins');
    assert.strictEqual(footer.shadowed, true, 'and is reported as a shadow');
    assert.deepStrictEqual(footer.shadows, ['theme:base'], 'naming the layer underneath it');
    assert.ok(footer.source.includes(path.join('themes', 'base')), 'source stays the framework file, what a materialize would copy');
  });

  // ─── omega customize --list ──────────────────────────────────────────────────

  test('--list prints every lane with its owning layer and the consumer\'s shadows', async (t) => {
    const root = consumer({ extra: { [BASE_FOOTER]: '<footer>mine</footer>' } });

    const output = await runIn(t, root, { list: true });

    assert.match(output, /Sections & components/, 'the section lane is printed');
    assert.match(output, /Includes/, 'the include lane is printed');
    assert.match(output, /Stylesheets/, 'the css lane is printed');
    assert.match(output, /Pages \(omega customize <url>\)/, 'the page lane is printed');
    assert.match(output, new RegExp(`${escapeRegex(BASE_FOOTER)}\\s+shadowed by you$`, 'm'), 'an owned file reads as shadowed, its row naming it once');
    assert.match(output, new RegExp(`${escapeRegex(MAIN_SHEET)}\\s+from (framework|theme:classy)`), 'an un-owned path names the layer it comes from');
  });

  // The company tree as a deploy's runner holds it: the generated layer beside the brand config
  test('a company theme\'s files are listed as theme:<id>, and customizing one copies it under the target\'s src/', async (t) => {
    const include = 'src/_includes/acme/banner.html';
    const banner = '<aside>the company banner</aside>\n';
    const root = webTarget({}, 'omega-web-overrides-company-', {
      brand: {
        'config/omega.json5': `{
          brand: { id: 'fixture', name: 'Fixture', url: 'https://fixture.example.com' },
          company: { id: 'overrides-fixture-co' },
          theme: { id: 'acme' },
          targets: { web: { type: 'web' } },
        }`,
        'config/company-resolved.json5': `{ config: {}, company: { id: 'overrides-fixture-co', name: 'Fixture Co' } }`,
        'config/company-resolved/themes/acme/_includes/acme/banner.html': banner,
      },
    });

    assert.match(await runIn(t, root, { list: true }), new RegExp(`${escapeRegex(include)}\\s+from theme:acme$`, 'm'));

    await runIn(t, root, { _: ['customize', include] });
    assert.ok(fs.readFileSync(path.join(root, include), 'utf8').endsWith(banner));
  });

  test('a page the consumer owns is listed by its URL, its row naming the file', async (t) => {
    const root = consumer({ extra: { 'src/pages/pricing.html': '---\npermalink: /pricing\n---\nmine\n' } });

    assert.match(await runIn(t, root, { list: true }), /^.*\/pricing\s+shadowed by you \(src\/pages\/pricing\.html\)$/m);
  });

  test('every file row --list prints starts at the target\'s folder, and the command takes a row exactly as printed', async (t) => {
    const root = consumer();
    const printed = await runIn(t, root, { list: true });
    const rows = [...printed.matchAll(/ {2,}(\S+) +from (?:framework|theme:)/g)].map((found) => found[1]).filter((row) => !row.startsWith('/'));

    assert.ok(rows.includes(BASE_FOOTER) && rows.includes(MAIN_SHEET), printed);
    assert.deepStrictEqual(rows.filter((row) => !row.startsWith('src/')), []);

    const row = rows.find((each) => each.startsWith('src/_sections/') && each.endsWith('section.html'));
    await runIn(t, root, { _: ['customize', row] });
    assert.ok(fs.existsSync(path.join(root, row)), `${row} was written where it was printed`);
  });

  test('a path typed without its src/ writes nothing, and the line names the right path', () => {
    const root = consumer();
    const { output, status } = refusedIn(root, '_includes/frontend/sections/footer.html');

    assert.ok(output.includes(`Did you mean "${BASE_FOOTER}"?`), output);
    assert.strictEqual(status, 1, output);
    assert.deepStrictEqual(fs.readdirSync(path.join(root, 'src')), ['pages'], 'nothing was written');
    assert.strictEqual(fs.existsSync(path.join(root, '_includes')), false, 'nor beside src/');
  });

  // ─── omega customize <path> ──────────────────────────────────────────────────

  test('a single include materializes at its shadow path, with a provenance header', async (t) => {
    const root = consumer();

    const output = await runIn(t, root, { _: ['customize', BASE_FOOTER] });
    const written = fs.readFileSync(path.join(root, BASE_FOOTER), 'utf8');
    const source = fs.readFileSync(mapFor(root).find((entry) => entry.path === BASE_FOOTER).source, 'utf8');

    assert.match(output, /Materialized src\/_includes\/frontend\/sections\/footer\.html\b.*theme:base layer's file/);
    assert.match(written, /^\{% comment %\}\n {2}omega:consumer-override: materialized by omega customize src\/_includes\/frontend\/sections\/footer\.html .* a copy of the theme:base layer's file\./, 'the header names the command and the source layer in Liquid comment form (never rendered)');
    assert.ok(written.endsWith(source), 'the file itself is a verbatim copy');
  });

  test('a stylesheet materializes into the consumer asset layer with a scss comment header', async (t) => {
    const root = consumer();
    const entry = mapFor(root).find((e) => e.kind === 'css' && e.path === MAIN_SHEET);

    await runIn(t, root, { _: ['customize', entry.path] });
    const written = fs.readFileSync(path.join(root, MAIN_SHEET), 'utf8');

    assert.match(written, /^\/\/ omega:consumer-override: materialized by omega customize src\/assets\/css\/main\.scss/, 'scss carries // comments, not liquid');
    assert.ok(written.endsWith(fs.readFileSync(entry.source, 'utf8')), 'verbatim below the header');
  });

  test('the provenance header carries the consumer-override marker in the first five lines', async (t) => {
    const root = consumer();

    // A materialize IS the deliberate consumer copy, so the file has to pass the
    // omega:guard shadow check without anybody hand-editing a marker in.
    // That hook reads the first FIVE lines only, in any comment syntax.
    for (const rel of [BASE_FOOTER, MAIN_SHEET]) {
      await runIn(t, root, { _: ['customize', rel] });
      const head = fs.readFileSync(path.join(root, rel), 'utf8').split('\n').slice(0, 5).join('\n');
      assert.match(head, /omega:consumer-override: materialized by omega customize /, `${rel} lost the marker the guard hook reads`);
    }
  });

  // ─── The css contract: a listed sheet is one the compile chain HONORS ────────

  test('every css entry the map offers actually wins when materialized, proved by a real compile', async (t) => {
    const root = consumer();
    const entries = mapFor(root).filter((entry) => entry.kind === 'css');

    assert.ok(entries.length, 'the lane is not empty');

    for (const entry of entries) {
      await runIn(t, root, { _: ['customize', entry.path] });
      fs.appendFileSync(path.join(root, entry.path), `\n.shadow-proof-${entry.path.replace(/\W/g, '-')} { color: red; }\n`);
    }

    const css = await compileCss(root);
    for (const entry of entries) {
      assert.ok(css.includes(`.shadow-proof-${entry.path.replace(/\W/g, '-')}`), `${entry.path}: the consumer's copy reached the compiled output`);
    }
  });

  test('unreachable partials are NOT listed: a consumer copy of one never loads', async () => {
    const root = consumer();
    const entries = mapFor(root).filter((entry) => entry.kind === 'css');

    // The reason the lane is narrow: bare relative @use/@import inside a theme
    // sheet resolves against the IMPORTING file before any loadPath, so a
    // consumer copy of a partial is dead weight. Offering it would be a lie.
    assert.ok(entries.every((entry) => !entry.path.split('/').some((segment) => segment.startsWith('_'))), 'no partials in the map');
    // And only ONE sheet: a page or layout sheet is never shadowed (every layer's
    // loads), so materializing one would DUPLICATE its rules, not replace them.
    // The map offers only what a consumer copy takes over.
    assert.ok(entries.every((entry) => entry.path === MAIN_SHEET), 'main.scss is the only sheet sass resolves by layer');
    assert.strictEqual(materializeOverride({ path: 'src/assets/css/base/_utilities.scss', consumerDir: path.join(root, 'src') }).status, 'unknown', 'and the verb refuses to write one');

    const utilities = path.join(root, 'src', 'assets', 'css', 'base', '_utilities.scss');
    fs.mkdirSync(path.dirname(utilities), { recursive: true });
    fs.writeFileSync(utilities, '.hand-rolled-partial-shadow { color: red; }\n');

    assert.ok(!(await compileCss(root)).includes('.hand-rolled-partial-shadow'), 'a hand-placed partial shadow is dead: exactly what the map refuses to promise');
  });

  test('a section asset file says what section resolution actually does', async (t) => {
    const root = consumer();
    const scss = mapFor(root).find((entry) => entry.kind === 'section' && entry.path.endsWith('section.scss'));

    const output = await runIn(t, root, { _: ['customize', scss.path] });
    const written = fs.readFileSync(path.join(root, scss.path), 'utf8');

    assert.match(written, /Sections resolve per ENTRY/, 'the header warns that markup and assets travel together');
    assert.match(output, /shadow the entry's section\.html too, or declare `inherit`/i, 'and so does the command');
  });

  test('materializing twice never overwrites: the second run says it exists and stops', async (t) => {
    const root = consumer();
    const target = path.join(root, BASE_FOOTER);

    await runIn(t, root, { _: ['customize', BASE_FOOTER] });
    fs.writeFileSync(target, '<footer>my edits</footer>');
    const output = await runIn(t, root, { _: ['customize', BASE_FOOTER] });

    assert.strictEqual(fs.readFileSync(target, 'utf8'), '<footer>my edits</footer>', 'the consumer\'s work survives');
    assert.match(output, /you already shadow src\/_includes\/frontend\/sections\/footer\.html/);
    assert.strictEqual(output.split(BASE_FOOTER).length - 1, 1, `the file is named once\n${output}`);
  });

  test('materializeOverride reports an unknown path instead of writing one', () => {
    const root = consumer();
    const result = materializeOverride({ path: 'src/_includes/nope/not-a-file.html', consumerDir: path.join(root, 'src') });

    assert.strictEqual(result.status, 'unknown');
    assert.strictEqual(fs.existsSync(path.join(root, 'src', '_includes', 'nope')), false, 'nothing is created for a miss');
  });

  test('a page URL still routes to the page lane: the file lane never swallows it', async (t) => {
    const root = consumer();

    const output = await runIn(t, root, { _: ['customize', '/pricing'] });

    assert.match(output, /(Materialized|Copied) src\/pages\//, 'the URL materialized a page, not a shadow file');
  });
});
