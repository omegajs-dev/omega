/**
 * `omega dev`'s watch rebuild must serve what was just written. The dev
 * loop keeps ONE Eleventy instance alive, and Eleventy only re-runs the config
 * callback when a changed file triggers a config reset — so layout content
 * (captured at config time by the virtual-template registration) and the
 * json-in-_includes data system (read at config time into site.data._includes)
 * both go stale on an edit: the rebuild logs "Wrote N files" and serves the
 * PREVIOUS render until the server is restarted.
 *
 * Real execution: a real temp app, Eleventy watcher, file edits and written
 * output; the assertions poll the written page until the rebuild lands.
 */
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, writeLinkedTree } = require('@omega.js/web/test');

const { configureOmega } = require('../../../../dist/index.js');
const { buildAssets } = require('../../../../dist/assets.js');
const { assetWatchDirs, registerTemplateWatchTargets, watchAssetSources } = require('../../../../dist/commands/dev.js');
const { assetLayers } = require('../../../../dist/layers.js');
const { refreshLiveManifest } = require('../../../../dist/live-manifest.js');
const { CLIENT_ENTRY } = require('../../../lib/web-target.js');

// A rebuild is chokidar's write-settle window (150ms) plus one build of the
// fixture; the timeout is the point at which "the edit never landed" is the
// only remaining explanation. It scales with the lane's load knob and
// with this machine's measured contention.
const { POLL_MS, buildRecorder, caseTimeoutMs, waitForRebuild, waitForWatched } = require('../../../lib/timeouts.js');
// Consecutive quiet polls (no build running) that mean the watch loop is done.
const DRAIN_QUIET_POLLS = 20;

const ACTIVE_THEME = 'toy-theme';

const SITE_DATA = {
  url: 'http://localhost:4000',
  brand: { id: 'watch', name: 'WatchCo', description: 'Watch-loop test brand' },
  meta: { title: 'WatchCo', description: 'Watch meta description' },
  theme: { id: ACTIVE_THEME },
};

// A minimal consumer app carrying EVERY layer of the layout chain: its own
// _layouts winner, a json-in-_includes data file, a consumer-local theme layer,
// and a packaged layer reached through a `node_modules/@omega.js/web` symlink,
// as a linked brand reaches it. One page per layer renders that layer's layout.
function app() {
  // The packaged tree lives OUTSIDE the target root: in a real linked brand the
  // symlink resolves to the monorepo, far outside cwd, and an escaping `../`
  // relative watch target makes Eleventy re-root its watcher and drop EVERY
  // reset. In-root would hide that.
  const packaged = mkTmp('omega-dev-pkg-');
  const root = writeLinkedTree({}, 'omega-dev-watch-', { '@omega.js/web': packaged });
  const src = path.join(root, 'src');
  // Every file written, so startWatch can wait until the watcher arms them.
  const files = new Set();
  const writer = (base) => (rel, contents) => {
    const abs = path.join(base, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, contents);
    files.add(abs);
  };
  const write = writer(src);
  const writePackaged = writer(packaged);
  const page = (layout, permalink, body) => [
    '---',
    `layout: ${layout}`,
    `permalink: ${permalink}`,
    '---',
    body,
  ].join('\n');

  write('_layouts/toy.html', '<main data-layout="BEFORE">{{ content }}</main>');
  write('_includes/nav.json', '{ label: "BEFORE" }');
  write(`themes/${ACTIVE_THEME}/_layouts/theme-toy.html`, '<main data-theme-layout="BEFORE">{{ content }}</main>');
  writePackaged('core/_layouts/core-toy.html', '<main data-core-layout="BEFORE">{{ content }}</main>');
  // The base theme layer of every chain — present, empty, exactly as a theme
  // that ships no layouts is.
  fs.mkdirSync(path.join(packaged, 'themes', 'classy'), { recursive: true });
  for (const set of ['sample-posts', 'sample-team', 'sample-updates']) {
    fs.mkdirSync(path.join(packaged, 'defaults', set), { recursive: true });
  }
  // Packaged default pages + showcase pages: layout-less, because the
  // real ones render against the real core layouts, which this fixture
  // replaces. Both are read at CONFIG time and registered as virtual
  // templates, so an edit only lands through a config reset.
  const defaultPage = (permalink, marker, body) => [
    '---',
    `permalink: ${permalink}`,
    '---',
    `<p ${marker}="BEFORE">${body}</p>`,
  ].join('\n');
  writePackaged('defaults/pages/default-toy.html', defaultPage('/default-page.html', 'data-default', 'default'));
  writePackaged('defaults/showcase/showcase-toy.html', defaultPage('/showcase-page.html', 'data-showcase', 'showcase'));

  // A consumer-local section: its template AND its json5 defaults are read
  // once per config registration (sections.js entry/template caches), so both
  // are config-time captures like the layouts.
  write('_sections/toy-section/section.html', '<section data-section="{{ args.label }}">toy</section>');
  write('_sections/toy-section/section.json5', '{ defaults: { label: "BEFORE" } }');

  write('pages/index.html', page('toy.html', '/', '<p data-nav="{{ site.data._includes.nav.label }}">home</p>'));
  write('pages/section-page.html', page('toy.html', '/section-page.html', '{% section "toy-section" %}'));
  write('pages/theme-page.html', page('theme-toy.html', '/theme-page.html', '<p>theme</p>'));
  write('pages/core-page.html', page('core-toy.html', '/core-page.html', '<p data-page="BEFORE">core</p>'));

  // The linked-brand shape: the framework is reached through node_modules,
  // whose subtree Eleventy's watcher ignores wholesale.
  const linked = path.join(root, 'node_modules', '@omega.js', 'web');

  const cwd = process.cwd();
  process.chdir(root);

  return {
    root,
    src,
    out: path.join(root, 'dist'),
    themesDir: path.join(linked, 'themes'),
    coreDir: path.join(linked, 'core'),
    defaultsDir: path.join(linked, 'defaults'),
    files,
    write,
    writePackaged,
    cleanup: () => process.chdir(cwd),
  };
}

/**
 * Start the dev loop's Eleventy the way `omega dev` wires it (one long-lived
 * instance, real watcher, no server) and hand back a reader that WAITS for the
 * rendered page to carry an expected marker. The watcher drives the rebuild —
 * exactly the path a hand edit takes — so the wait is a poll of the written
 * output: green resolves as soon as the rebuild lands, a rebuild
 * that serves the stale capture fails at the timeout.
 */
async function startWatch(t, fixture, options = {}) {
  const Eleventy = require('@11ty/eleventy').default;
  // Eleventy re-runs the config callback ONLY on a config reset — counting
  // the runs is how a reset is told apart from an incremental rebuild.
  const configRuns = { count: 0 };
  // What the watcher actually did, for a timeout's failure message.
  const builds = buildRecorder();
  const elev = new Eleventy(fixture.src, fixture.out, {
    quietMode: true,
    configPath: false,
    config: (eleventyConfig) => {
      configRuns.count += 1;
      eleventyConfig.on('eleventy.before', builds.onStart);
      eleventyConfig.on('eleventy.after', builds.onFinish);
      registerTemplateWatchTargets(eleventyConfig, {
        consumerDir: fixture.src,
        activeTheme: ACTIVE_THEME,
        themesDir: fixture.themesDir,
        coreDir: fixture.coreDir,
        defaultsDir: fixture.defaultsDir,
      });
      // What `omega dev` registers beside them (the asset manifest).
      (options.watchTargets || []).forEach((target) => eleventyConfig.addWatchTarget(target));
      if (options.chokidarConfig) eleventyConfig.setChokidarConfig(options.chokidarConfig);
      return configureOmega(eleventyConfig, {
        consumerDir: fixture.src,
        siteData: SITE_DATA,
        activeTheme: ACTIVE_THEME,
        themesDir: fixture.themesDir,
        coreDir: fixture.coreDir,
        defaultsDir: fixture.defaultsDir,
        environment: 'development',
        assetManifest: options.assetManifest || {
          js: { main: '/assets/js/main-TEST.js', pages: {} },
          css: { main: '/assets/css/main-TEST.css', pages: {}, layouts: {} },
        },
      });
    },
  });

  await elev.init();
  await elev.watch();
  t.after(async () => {
    await elev.stopWatch();
    // The page poll returns on the marker while the rest of the pages are
    // still being written (and one more rebuild may be queued behind it): the
    // case ends only once the loop has been QUIET for a stretch.
    for (let quiet = 0; quiet < DRAIN_QUIET_POLLS;) {
      await delay(POLL_MS);
      quiet = elev.watchManager.isBuildRunning() ? 0 : quiet + 1;
    }
    fixture.cleanup();
  });
  await waitForWatched({ watcher: elev.watcher, files: [...fixture.files, ...(options.watchTargets || [])] });

  const page = (file = 'index.html') => fs.readFileSync(path.join(fixture.out, file), 'utf8');

  return {
    page,
    configRuns,
    pageBecomes(pattern, message, file, nudge) {
      return waitForRebuild({ read: () => page(file), pattern, message, builds, nudge });
    },
  };
}

describe('dev-watch', () => {
  test('a watched _layouts edit is served by the very next rebuild', { timeout: caseTimeoutMs() }, async (t) => {
    const fixture = app();
    const watch = await startWatch(t, fixture);

    assert.match(watch.page(), /data-layout="BEFORE"/, 'the first build renders the authored layout');

    fixture.write('_layouts/toy.html', '<main data-layout="AFTER">{{ content }}</main>');
    await watch.pageBecomes(/data-layout="AFTER"/, 'the rebuild serves the edit, not the config-time capture');

    // A second edit proves the loop keeps invalidating: the reset rebuilds the
    // config, and the NEXT edit must reset the rebuilt one too.
    fixture.write('_layouts/toy.html', '<main data-layout="AGAIN">{{ content }}</main>');
    await watch.pageBecomes(/data-layout="AGAIN"/, 'every later edit lands too');
  });

  // The watcher Linux gets on every platform: chokidar's directory walk, not
  // FSEvents. Its `ready` fires before the walk ends while any watch root is
  // missing, so an edit made the moment watch() resolves can predate the
  // file's own watcher.
  test('an edit made the moment the watch starts lands on the walk-based watcher', { timeout: caseTimeoutMs() }, async (t) => {
    const fixture = app();
    const watch = await startWatch(t, fixture, { chokidarConfig: { useFsEvents: false } });

    fixture.write('_layouts/toy.html', '<main data-layout="AFTER">{{ content }}</main>');
    await watch.pageBecomes(/data-layout="AFTER"/, 'the first edit after watch() resolves is seen');
  });

  test('a watched _includes json edit is served by the very next rebuild', { timeout: caseTimeoutMs() }, async (t) => {
    const fixture = app();
    const watch = await startWatch(t, fixture);

    assert.match(watch.page(), /data-nav="BEFORE"/, 'the first build renders the authored data file');

    fixture.write('_includes/nav.json', '{ label: "AFTER" }');
    await watch.pageBecomes(/data-nav="AFTER"/, 'site.data._includes is recomposed on the rebuild');

    fixture.write('_includes/nav.json', '{ label: "AGAIN" }');
    await watch.pageBecomes(/data-nav="AGAIN"/, 'every later edit lands too');
  });

  test('a watched theme-layer _layouts edit is served by the very next rebuild', { timeout: caseTimeoutMs() }, async (t) => {
    const fixture = app();
    const watch = await startWatch(t, fixture);

    assert.match(watch.page('theme-page.html'), /data-theme-layout="BEFORE"/, 'the first build renders the theme layer\'s layout');

    fixture.write(`themes/${ACTIVE_THEME}/_layouts/theme-toy.html`, '<main data-theme-layout="AFTER">{{ content }}</main>');
    await watch.pageBecomes(/data-theme-layout="AFTER"/, 'the rebuild serves the theme-layer edit', 'theme-page.html');

    fixture.write(`themes/${ACTIVE_THEME}/_layouts/theme-toy.html`, '<main data-theme-layout="AGAIN">{{ content }}</main>');
    await watch.pageBecomes(/data-theme-layout="AGAIN"/, 'every later edit lands too', 'theme-page.html');
  });

  test('a watched packaged-layer _layouts edit is served by the very next rebuild', { timeout: caseTimeoutMs() }, async (t) => {
    const fixture = app();
    const watch = await startWatch(t, fixture);

    assert.match(watch.page('core-page.html'), /data-core-layout="BEFORE"/, 'the first build renders the core layer\'s layout');

    // The first packaged edit gets the re-save nudge: the fresh packaged dir's
    // FSEvents stream can still be initializing when this save lands, and a save
    // that predates the stream is never replayed. The nudge stops on the first
    // build event, so a woken-but-stale rebuild still fails.
    const editPackaged = () => fixture.writePackaged('core/_layouts/core-toy.html', '<main data-core-layout="AFTER">{{ content }}</main>');
    editPackaged();
    await watch.pageBecomes(/data-core-layout="AFTER"/, 'the rebuild serves the packaged-layer edit: the node_modules ignore does not swallow it', 'core-page.html', editPackaged);

    fixture.writePackaged('core/_layouts/core-toy.html', '<main data-core-layout="AGAIN">{{ content }}</main>');
    await watch.pageBecomes(/data-core-layout="AGAIN"/, 'every later edit lands too', 'core-page.html');
  });

  test('a watched defaults/pages edit is served by the very next rebuild', { timeout: caseTimeoutMs() }, async (t) => {
    const fixture = app();
    const watch = await startWatch(t, fixture);

    assert.match(watch.page('default-page.html'), /data-default="BEFORE"/, 'the first build renders the packaged default page');

    fixture.writePackaged('defaults/pages/default-toy.html', '---\npermalink: /default-page.html\n---\n<p data-default="AFTER">default</p>');
    await watch.pageBecomes(/data-default="AFTER"/, 'the rebuild serves the defaults edit, not the config-time capture', 'default-page.html');

    fixture.writePackaged('defaults/pages/default-toy.html', '---\npermalink: /default-page.html\n---\n<p data-default="AGAIN">default</p>');
    await watch.pageBecomes(/data-default="AGAIN"/, 'every later edit lands too', 'default-page.html');
  });

  test('a watched defaults/showcase edit is served by the very next rebuild', { timeout: caseTimeoutMs() }, async (t) => {
    const fixture = app();
    const watch = await startWatch(t, fixture);

    assert.match(watch.page('showcase-page.html'), /data-showcase="BEFORE"/, 'the first build renders the packaged showcase page');

    fixture.writePackaged('defaults/showcase/showcase-toy.html', '---\npermalink: /showcase-page.html\n---\n<p data-showcase="AFTER">showcase</p>');
    await watch.pageBecomes(/data-showcase="AFTER"/, 'the rebuild serves the showcase edit, not the config-time capture', 'showcase-page.html');

    fixture.writePackaged('defaults/showcase/showcase-toy.html', '---\npermalink: /showcase-page.html\n---\n<p data-showcase="AGAIN">showcase</p>');
    await watch.pageBecomes(/data-showcase="AGAIN"/, 'every later edit lands too', 'showcase-page.html');
  });

  test('a watched _sections edit is served by the very next rebuild', { timeout: caseTimeoutMs() }, async (t) => {
    const fixture = app();
    const watch = await startWatch(t, fixture);

    assert.match(watch.page('section-page.html'), /data-section="BEFORE"/, 'the first build renders the authored section');

    fixture.write('_sections/toy-section/section.html', '<section data-section="AFTER-{{ args.label }}">toy</section>');
    await watch.pageBecomes(/data-section="AFTER-BEFORE"/, 'the rebuild serves the section template edit, not the cached parse', 'section-page.html');

    fixture.write('_sections/toy-section/section.json5', '{ defaults: { label: "AFTER" } }');
    await watch.pageBecomes(/data-section="AFTER-AFTER"/, 'the section defaults are re-read too', 'section-page.html');
  });

  // The font preloads live in the asset manifest, picked off the compiled sheet's
  // @font-face rules, so the CSS lane's watcher (not a config-time capture) is what
  // a theme's font edit rebuilds: it folds the list into the live manifest and
  // rewrites the manifest FILE, which Eleventy watches, so the re-render follows.
  test('a theme @font-face edit reaches the served head, through the manifest file', { timeout: caseTimeoutMs() }, async (t) => {
    const fixture = app();

    // The consumer-local theme layer the dev asset lane compiles
    // (assetLayers): its own main.scss, its own vendored face.
    const themeLayer = path.join(fixture.src, 'themes', ACTIVE_THEME);
    const face = (name) => `@font-face { font-family: ${name}; src: url(/assets/fonts/${name}.woff2); unicode-range: U+0000-00FF; }`;
    fs.mkdirSync(path.join(themeLayer, 'css'), { recursive: true });
    fs.mkdirSync(path.join(themeLayer, 'fonts'), { recursive: true });
    fs.writeFileSync(path.join(themeLayer, 'fonts', 'aaa.woff2'), 'face');
    fs.writeFileSync(path.join(themeLayer, 'css', 'main.scss'), face('aaa'));
    // The same loop core/_includes/core/head.html runs, on a page of its own.
    fixture.write('pages/fonts-page.html', [
      '---',
      'permalink: /fonts-page.html',
      '---',
      '{% for font in assetManifest.fontPreloads %}<link rel="preload" href="{{ font }}"/>{% endfor %}',
    ].join('\n'));

    const build = (only) => buildAssets({
      layers: [themeLayer],
      themeRoots: [themeLayer],
      sectionRoots: [themeLayer],
      themesDir: fixture.themesDir,
      coreDir: fixture.coreDir,
      outDir: fixture.out,
      dev: true,
      only: only || 'css',
    });

    const manifestPath = path.join(fixture.root, '.omega', 'asset-manifest.json');
    const manifest = await build('css');
    fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

    const watcher = watchAssetSources({ dirs: [themeLayer], build, manifest, manifestPath });
    t.after(() => watcher.close());

    const watch = await startWatch(t, fixture, { assetManifest: manifest, watchTargets: [manifestPath] });
    assert.match(watch.page('fonts-page.html'), /"\/assets\/fonts\/aaa\.woff2"/, 'the first build preloads the authored face');

    fs.writeFileSync(path.join(themeLayer, 'fonts', 'mmm.woff2'), 'face');
    // The theme layer's watch root is seconds old here, so the first save can
    // fall before its FSEvents stream starts: the nudge re-fires it until
    // a build shows life (a rebuild that woke and served stale bytes still fails).
    const declareBoth = () => fs.writeFileSync(path.join(themeLayer, 'css', 'main.scss'), `${face('aaa')}\n${face('mmm')}`);
    declareBoth();
    await watch.pageBecomes(
      /"\/assets\/fonts\/mmm\.woff2"/,
      'the head the watcher serves carries the face the theme just declared',
      'fonts-page.html',
      declareBoth,
    );
    assert.match(fs.readFileSync(manifestPath, 'utf8'), /mmm\.woff2/, 'the manifest file (the courier whose change is what Eleventy watches) carries it too');
  });

  // A brand hero animation sits outside every asset tree (src/_hero), so only the
  // watcher's own list can see its script. The bundle the next page load fetches
  // must carry the edit.
  test('a brand hero animation script edit rebuilds the main bundle', { timeout: caseTimeoutMs() }, async (t) => {
    const fixture = app();
    t.after(() => fixture.cleanup());
    fixture.write('assets/js/main.js', 'export default function main() {}\n');
    // The one core module the boot runtime imports, through the `__main_assets__` alias
    fixture.writePackaged('core/js/libs/dev.js', 'export default function dev() {}\n');
    fixture.write('_hero/toy-hero/index.html', '<canvas data-toy-hero></canvas>');
    const script = (marker) => fixture.write('_hero/toy-hero/script.js', `export default function init() { return '${marker}'; }\n`);
    script('HERO-BEFORE');

    const layering = { consumerDir: fixture.src, siteData: SITE_DATA, themesDir: fixture.themesDir, coreDir: fixture.coreDir };
    const builds = buildRecorder();
    const build = async (only) => {
      builds.onStart();
      const next = await buildAssets({
        ...assetLayers(layering),
        themesDir: fixture.themesDir,
        coreDir: fixture.coreDir,
        outDir: fixture.out,
        clientEntry: CLIENT_ENTRY,
        dev: true,
        only,
      });
      builds.onFinish();
      return next;
    };

    const manifest = await build();
    const bundle = () => fs.readFileSync(path.join(fixture.out, manifest.js.main.slice(1)), 'utf8');
    assert.match(bundle(), /HERO-BEFORE/, 'the first build bundles the brand hero animation\'s script');

    const watcher = watchAssetSources({ dirs: assetWatchDirs(layering), build });
    t.after(() => watcher.close());

    const edit = () => script('HERO-AFTER');
    edit();
    await waitForRebuild({
      read: bundle,
      pattern: /HERO-AFTER/,
      message: 'the hero script edit rebuilds the bundle the next page load serves',
      builds,
      nudge: edit,
    });
  });

  test('a css rebuild folds its font preloads into the live manifest', { timeout: caseTimeoutMs() }, () => {
    const manifest = { css: { main: '/assets/css/main.css' }, fontPreloads: ['/assets/fonts/aaa.woff2'] };

    assert.strictEqual(refreshLiveManifest(manifest, { fontPreloads: ['/assets/fonts/mmm.woff2'] }), true, 'a moved list is reported: that answer is what rewrites the manifest file');
    assert.deepStrictEqual(manifest.fontPreloads, ['/assets/fonts/mmm.woff2'], 'and it is written into the live object in place: the engine holds THIS reference');

    assert.strictEqual(refreshLiveManifest(manifest, { fontPreloads: ['/assets/fonts/mmm.woff2'] }), false, 'the SAME list is no change: an unchanged head must not trigger a re-render');

    assert.strictEqual(refreshLiveManifest(manifest, { fontPreloads: [] }), true, 'a theme that dropped its @font-face rules drops its preloads');
    assert.deepStrictEqual(manifest.fontPreloads, []);

    // A js-only rebuild returns before the css lane, so it carries no list.
    assert.strictEqual(refreshLiveManifest(manifest, { js: { main: '/assets/js/main.js' } }), false, 'a js rebuild leaves the list alone');
    assert.deepStrictEqual(manifest.fontPreloads, []);
    assert.strictEqual(manifest.css.main, '/assets/css/main.css', 'and nothing else in the manifest moves');
  });

  test('a js rebuild folds its entry imports into the live manifest', { timeout: caseTimeoutMs() }, () => {
    const before = { '/assets/js/main.js': ['/assets/js/chunks/chunk-AAAA.js'] };
    const after = { '/assets/js/main.js': ['/assets/js/chunks/chunk-AAAA.js', '/assets/js/chunks/chunk-MMMM.js'] };
    const manifest = { js: { main: '/assets/js/main.js', imports: before }, css: { main: '/assets/css/main.css' } };

    assert.strictEqual(refreshLiveManifest(manifest, { js: { main: '/assets/js/main.js', imports: after } }), true, 'a moved map is reported: that answer is what rewrites the manifest file');
    assert.deepStrictEqual(manifest.js.imports, after, 'and it is written into the live object in place, the one the engine holds');

    assert.strictEqual(refreshLiveManifest(manifest, { js: { main: '/assets/js/main.js', imports: structuredClone(after) } }), false, 'the SAME map is no change: an unchanged page must not trigger a re-render');

    // A css-only rebuild returns before the js lane, so it carries no map.
    assert.strictEqual(refreshLiveManifest(manifest, { css: { main: '/assets/css/main.css' } }), false, 'a css rebuild leaves the map alone');
    assert.deepStrictEqual(manifest.js.imports, after);
    assert.strictEqual(manifest.js.main, '/assets/js/main.js', 'and nothing else in the manifest moves');
  });

  test('an ordinary page edit rebuilds incrementally: no config reset', { timeout: caseTimeoutMs() }, async (t) => {
    const fixture = app();
    const watch = await startWatch(t, fixture);

    const runsAfterFirstBuild = watch.configRuns.count;

    fixture.write('pages/core-page.html', [
      '---',
      'layout: core-toy.html',
      'permalink: /core-page.html',
      '---',
      '<p data-page="AFTER">core</p>',
    ].join('\n'));
    await watch.pageBecomes(/data-page="AFTER"/, 'the page edit lands', 'core-page.html');

    assert.strictEqual(watch.configRuns.count, runsAfterFirstBuild, 'a content edit never re-runs the config: page edits stay on the incremental path');

    // The contrast: a layout edit DOES reset, so the counter is a real signal
    // and not a constant.
    fixture.write('_layouts/toy.html', '<main data-layout="AFTER">{{ content }}</main>');
    await watch.pageBecomes(/data-layout="AFTER"/, 'the layout edit lands');
    assert.ok(watch.configRuns.count > runsAfterFirstBuild, 'a layout edit re-runs the config (the reset)');
  });
});
