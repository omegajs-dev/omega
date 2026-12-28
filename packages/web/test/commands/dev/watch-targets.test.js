/**
 * The dev loop's config-reset watch targets are DERIVED, never listed:
 * `configureOmega` reads through the captured-read helper, and
 * `registerTemplateWatchTargets` registers the union those reads recorded.
 *
 * This suite is the static contract over a stub Eleventy config: the union
 * covers at least every directory in the hand list below.
 * commands/dev/watch/rebuild.serial.test.js proves the resets through a real watcher.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, writeLinkedTree } = require('@omega.js/web/test');

const { configureOmega } = require('../../../dist/index.js');
const { assetWatchDirs, registerTemplateWatchTargets } = require('../../../dist/commands/dev.js');
const { resolveThemeLayers } = require('../../../dist/layers.js');

const ACTIVE_THEME = 'toy-theme';

const SITE_DATA = {
  url: 'http://localhost:4000',
  brand: { id: 'watch', name: 'WatchCo' },
  meta: { title: 'WatchCo', description: 'Watch meta description' },
  theme: { id: ACTIVE_THEME },
};

// The least a dev loop must watch, by hand so a lost target fails loudly: the
// defaults tree whole, consumer + layer _layouts/_includes, consumer + theme
// _sections/_components, the theme fonts dirs.
function legacyWatchTargets(options) {
  const themeLayers = resolveThemeLayers({
    activeTheme: options.activeTheme,
    consumerDir: options.consumerDir,
    themesDir: options.themesDir,
  });
  const targets = new Set();

  if (fs.existsSync(options.defaultsDir)) targets.add(fs.realpathSync(options.defaultsDir));

  for (const dir of ['_layouts', '_includes']) {
    targets.add(path.join(options.consumerDir, dir));
    for (const layer of [...themeLayers, options.coreDir]) {
      const target = path.join(layer, dir);
      if (fs.existsSync(target)) targets.add(fs.realpathSync(target));
    }
  }

  for (const dir of ['_sections', '_components']) {
    targets.add(path.join(options.consumerDir, dir));
    for (const layer of themeLayers) {
      const target = path.join(layer, dir);
      if (fs.existsSync(target)) targets.add(fs.realpathSync(target));
    }
  }

  for (const layer of themeLayers) {
    const target = path.join(layer, 'fonts');
    if (fs.existsSync(target)) targets.add(fs.realpathSync(target));
  }

  return [...targets];
}

/**
 * A consumer app carrying every layer of the chain, packaged tree included —
 * reached the way a linked brand reaches it (a node_modules symlink over a
 * tree OUTSIDE cwd), because the path FORM of an out-of-cwd target is part of
 * the contract.
 */
function app(t) {
  const packaged = mkTmp('omega-watch-pkg-');
  const root = writeLinkedTree({}, 'omega-watch-targets-', { '@omega.js/web': packaged });
  const src = path.join(root, 'src');
  const write = (base) => (rel, contents) => {
    const abs = path.join(base, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, contents);
  };
  const writeSrc = write(src);
  const writePackaged = write(packaged);

  writeSrc('pages/index.html', '---\npermalink: /\n---\n<p>home</p>');
  writeSrc('_layouts/toy.html', '<main>{{ content }}</main>');
  writeSrc('_includes/nav.json', '{ label: "BEFORE" }');
  writeSrc('_sections/toy-section/section.html', '<section>toy</section>');
  writeSrc('_sections/toy-section/section.json5', '{ defaults: { label: "BEFORE" } }');
  writeSrc(`themes/${ACTIVE_THEME}/_layouts/theme-toy.html`, '<main>{{ content }}</main>');
  writeSrc(`themes/${ACTIVE_THEME}/fonts/aaa-400-normal-latin.woff2`, 'face');
  writePackaged('core/_layouts/core-toy.html', '<main>{{ content }}</main>');
  writePackaged('core/_includes/core/head.html', '<head></head>');
  fs.mkdirSync(path.join(packaged, 'themes', 'classy'), { recursive: true });
  for (const set of ['sample-posts', 'sample-team', 'sample-updates']) {
    fs.mkdirSync(path.join(packaged, 'defaults', set), { recursive: true });
  }
  writePackaged('defaults/pages/default-toy.html', '---\npermalink: /default-page.html\n---\n<p>default</p>');
  writePackaged('defaults/showcase/showcase-toy.html', '---\npermalink: /showcase-page.html\n---\n<p>showcase</p>');

  const linked = path.join(root, 'node_modules', '@omega.js', 'web');

  const cwd = process.cwd();
  process.chdir(root);
  t.after(() => process.chdir(cwd));

  return {
    root,
    consumerDir: src,
    themesDir: path.join(linked, 'themes'),
    coreDir: path.join(linked, 'core'),
    defaultsDir: path.join(linked, 'defaults'),
    activeTheme: ACTIVE_THEME,
  };
}

// Enough Eleventy config surface for one configureOmega pass — the watch
// targets are the product under test, everything else is a sink.
function stubConfig() {
  const watched = [];
  const noop = () => {};
  const config = {
    watched,
    addWatchTarget: (target, options) => watched.push({ target, options }),
    setLiquidOptions: noop,
    setIncludesDirectory: noop,
    amendLibrary: noop,
    addGlobalData: noop,
    addPreprocessor: noop,
    addFilter: noop,
    addUrlTransform: noop,
    addTransform: noop,
    addTemplate: noop,
    addCollection: noop,
    // Eleventy hands a function plugin the config itself.
    addPlugin: (plugin, ...args) => plugin(config, ...args),
    on: noop,
    ignores: new Set(),
  };
  return config;
}

// Does a watcher over `dir` see events for `target`? (Watch targets are
// recursive, so a dir covers itself and everything under it.)
const covers = (dir, target) => target === dir || target.startsWith(dir + path.sep);

function configure(config, fixture, siteData = SITE_DATA) {
  return configureOmega(config, {
    consumerDir: fixture.consumerDir,
    siteData,
    activeTheme: fixture.activeTheme,
    brandRoot: fixture.brandRoot,
    companyRoot: fixture.companyRoot,
    themesDir: fixture.themesDir,
    coreDir: fixture.coreDir,
    defaultsDir: fixture.defaultsDir,
    environment: 'development',
    assetManifest: { js: { pages: {} }, css: { pages: {}, layouts: {} } },
  });
}

function registeredForms(fixture) {
  const config = stubConfig();
  registerTemplateWatchTargets(config);
  configure(config, fixture);
  return config.watched;
}

/** The folders of registered targets, each spelled absolute: a relative one starts at cwd, the fixture's root. */
const foldersOf = (forms) => forms.map((entry) => path.resolve(entry.target));

describe('dev-watch-targets', () => {
  test('the recorded union covers every target the hand list registered', (t) => {
    const fixture = app(t);
    const registered = foldersOf(registeredForms(fixture));

    // COVERAGE, not membership: a watch target is recursive, so containment pruning
    // drops a recorded dir whose recorded ancestor already watches it (`_sections/
    // toy-section` rides `_sections`, the defaults tree rides its root). What may
    // never happen is a hand-list dir no target covers.
    for (const target of legacyWatchTargets(fixture)) {
      assert.ok(registered.some((folder) => covers(folder, target)), `${target} is watched by no registered target: the derivation may only ever add coverage`);
    }
  });

  test('a target whose ancestor is already registered is pruned away', (t) => {
    const fixture = app(t);
    const registered = foldersOf(registeredForms(fixture));

    const entryDir = path.join(fixture.consumerDir, '_sections', 'toy-section');
    assert.ok(registered.includes(path.join(fixture.consumerDir, '_sections')), 'the sections root is the target');
    assert.ok(!registered.includes(entryDir), 'one recursive watcher already covers every entry folder under it');

    for (const form of registered) {
      assert.ok(!registered.some((other) => other !== form && covers(other, form)), `${form} sits under another registered target: one dir, one watcher`);
    }
  });

  test('the consumer scan dirs stay OFF the reset lane', (t) => {
    const fixture = app(t);
    const registered = foldersOf(registeredForms(fixture));

    // pages/ and the collection dirs are where a brand's
    // content lives. A reset target on either would rebuild the whole Eleventy
    // config on every page edit: the incremental contract (watch/rebuild.serial.test.js)
    // dies the moment one appears here.
    for (const dir of ['pages', '_posts', '_team', '_updates']) {
      const target = path.join(fixture.consumerDir, dir);
      assert.ok(!registered.some((folder) => covers(folder, target)), `${target} resets the config: the content lanes are rescan captures, never resets`);
    }
  });

  test('every derived target resets the config', (t) => {
    const fixture = app(t);

    for (const entry of registeredForms(fixture)) {
      assert.deepStrictEqual(entry.options, { resetConfig: true }, `${entry.target} must force a config reset`);
    }
  });

  test('a config build that throws still registers what it read', (t) => {
    const fixture = app(t);
    const config = stubConfig();
    registerTemplateWatchTargets(config);

    // A real config-time failure, part way through the build: an unknown
    // collection name in dev.limitCollections. Everything read before it (the
    // layers, the sections, the defaults tree) is already recorded.
    assert.throws(() => configure(config, fixture, { ...SITE_DATA, dev: { limitCollections: { bogus: 5 } } }), { message: /limitCollections/ });

    const registered = foldersOf(config.watched);
    assert.ok(registered.includes(path.join(fixture.consumerDir, '_layouts')), 'the scope closes in a finally: a broken config must still watch the dirs where its fix will land, or the fix needs a restart to be seen');
  });

  test('a theme folder the company gains later is watched from the first build, and one it holds at boot is the asset watcher\'s', (t) => {
    const fixture = app(t);
    const companyRoot = mkTmp('omega-watch-company-');
    // Authored mid-session: no level holds it while the config builds
    const later = { ...fixture, activeTheme: 'company-skin', brandRoot: fixture.root, companyRoot };
    const folder = path.join(companyRoot, 'themes', 'company-skin');

    const registered = registeredForms(later).map((entry) => entry.target);
    assert.ok(registered.includes(path.join(fs.realpathSync(companyRoot), 'themes', 'company-skin')), registered.join('\n'));

    fs.mkdirSync(folder, { recursive: true });
    assert.ok(assetWatchDirs({ ...later, siteData: { theme: { id: 'company-skin' } } }).includes(folder));
  });

  test('a folder is named once: relative inside cwd, one whose name starts with two dots too, and absolute outside', (t) => {
    const fixture = app(t);
    const dotted = path.join(fixture.root, '..site');
    const namesOf = (options, folder) => registeredForms(options).map((entry) => entry.target).filter((form) => path.resolve(form) === folder);

    const packaged = path.join(fs.realpathSync(fixture.coreDir), '_layouts');
    assert.deepStrictEqual(namesOf(fixture, packaged), [packaged]);
    // An escaping `../` target re-roots Eleventy's paths, and no edit below it resets the config
    assert.deepStrictEqual(registeredForms(fixture).map((entry) => entry.target).filter((form) => form.startsWith(`..${path.sep}`)), []);
    assert.deepStrictEqual(namesOf(fixture, path.join(fixture.consumerDir, '_layouts')), [path.join('src', '_layouts')]);

    fs.renameSync(fixture.consumerDir, dotted);
    assert.deepStrictEqual(namesOf({ ...fixture, consumerDir: dotted }, path.join(dotted, '_layouts')), [path.join('..site', '_layouts')]);
  });
});
