/**
 * The rescan lane end to end, in two halves:
 *  1. `watchRescanTargets`, the dev loop's light fs.watch over the recorded
 *     rescan union: a file lands, the affected capture re-runs, nothing resets.
 *  2. The live gate through a REAL Eleventy watch: a brand writes its first
 *     real post and the sample corpus steps aside on the next rebuild, with
 *     no config reset, the incremental contract (rebuild.serial.test.js)
 *     this lane exists to protect.
 * Real files, a real watcher, real written output: the ordering between the
 * user's file event and Eleventy's own rebuild is the whole point, and a mock
 * would decide it for us.
 */
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, writeLinkedTree } = require('@omega.js/web/test');

const { configureOmega } = require('../../../../dist/index.js');
const { registerTemplateWatchTargets, watchRescanTargets } = require('../../../../dist/commands/dev.js');

// The rebuild timeout scales with the lane's load knob and with this
// machine's measured contention.
const { POLL_MS, buildRecorder, caseTimeoutMs, rebuildTimeoutMs, waitForFileEvents, waitForQuiet, waitForRebuild, waitForWatched } = require('../../../lib/timeouts.js');

const ACTIVE_THEME = 'toy-theme';

const SITE_DATA = {
  url: 'http://localhost:4000',
  brand: { id: 'live', name: 'LiveCo' },
  meta: { title: 'LiveCo', description: 'Live decisions test brand' },
  theme: { id: ACTIVE_THEME },
};

// A content-less brand: the sample corpus renders, and pages/ + the collection
// dirs are the rescan lane. The packaged tree sits OUTSIDE the target root and is
// reached through a node_modules symlink, the way a linked brand reaches it.
function target() {
  const packaged = mkTmp('omega-live-pkg-');
  const root = writeLinkedTree({}, 'omega-live-', { '@omega.js/web': packaged });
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

  // The blog listing IS the assertion surface: which posts a build ships is
  // the sample gate's whole product.
  write('pages/blog.html', [
    '---',
    'permalink: /blog.html',
    '---',
    '{% for post in collections.posts %}<p data-post="{{ post.data.title }}"></p>{% endfor %}',
  ].join('\n'));

  fs.mkdirSync(path.join(packaged, 'themes', 'classy'), { recursive: true });
  fs.mkdirSync(path.join(packaged, 'defaults', 'pages'), { recursive: true });
  fs.mkdirSync(path.join(packaged, 'defaults', 'showcase'), { recursive: true });
  for (const set of ['sample-team', 'sample-updates']) {
    fs.mkdirSync(path.join(packaged, 'defaults', set), { recursive: true });
  }
  writePackaged('defaults/sample-posts/2026-07-18-sample.md', [
    '---',
    'title: Sample Post',
    'tags: posts',
    '---',
    'sample body',
  ].join('\n'));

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
    cleanup: () => process.chdir(cwd),
  };
}

async function startWatch(t, fixture) {
  const Eleventy = require('@11ty/eleventy').default;
  const configRuns = { count: 0 };
  // What the watcher actually did, for a timeout's failure message.
  const builds = buildRecorder();
  const watchers = [];
  const elev = new Eleventy(fixture.src, fixture.out, {
    quietMode: true,
    configPath: false,
    config: (eleventyConfig) => {
      configRuns.count += 1;
      eleventyConfig.on('eleventy.before', builds.onStart);
      eleventyConfig.on('eleventy.after', builds.onFinish);
      registerTemplateWatchTargets(eleventyConfig, {
        onRescans: (targets) => watchers.push(...watchRescanTargets(targets)),
      });
      return configureOmega(eleventyConfig, {
        consumerDir: fixture.src,
        siteData: SITE_DATA,
        activeTheme: ACTIVE_THEME,
        themesDir: fixture.themesDir,
        coreDir: fixture.coreDir,
        defaultsDir: fixture.defaultsDir,
        environment: 'development',
        sampleAnchor: '2026-07-18',
        assetManifest: { js: { pages: {} }, css: { pages: {}, layouts: {} } },
      });
    },
  });

  await waitForFileEvents();
  await elev.init();
  await elev.watch();
  t.after(async () => {
    await waitForQuiet({ elev, builds });
    await elev.stopWatch();
    watchers.forEach((watcher) => watcher.close());
    fixture.cleanup();
  });
  await waitForWatched({ watcher: elev.watcher, files: [...fixture.files] });

  const page = (file = 'blog.html') => fs.readFileSync(path.join(fixture.out, file), 'utf8');

  return {
    page,
    configRuns,
    pageBecomes(pattern, message, file, nudge) {
      return waitForRebuild({ read: () => page(file), pattern, message, builds, nudge });
    },
  };
}

describe('live-decisions', () => {
  test('the rescan watcher re-runs the affected capture when its dir changes', { timeout: caseTimeoutMs() }, async (t) => {
    const root = mkTmp('omega-rescan-');
    fs.mkdirSync(path.join(root, 'pages'), { recursive: true });
    fs.mkdirSync(path.join(root, '_team'), { recursive: true });
    await waitForFileEvents();
    const runs = { pages: 0, team: 0 };
    const watchers = watchRescanTargets([
      { dir: path.join(root, 'pages'), kind: 'rescan', rerun: () => { runs.pages += 1; } },
      { dir: path.join(root, '_team'), kind: 'rescan', rerun: () => { runs.team += 1; } },
    ]);
    t.after(() => watchers.forEach((watcher) => watcher.close()));

    // Arming a recursive watcher costs one platform event on macOS (a `change`
    // on the dir itself), so the baseline is whatever the watchers have settled
    // at: the DELTA is what the file edit caused.
    await delay(500);
    const baseline = { ...runs };

    fs.writeFileSync(path.join(root, 'pages', 'about.md'), '---\npermalink: /about\n---\nabout');

    const deadline = Date.now() + rebuildTimeoutMs();
    while (runs.pages === baseline.pages && Date.now() < deadline) {
      await delay(POLL_MS);
    }
    assert.strictEqual(runs.pages, baseline.pages + 1, 'the pages capture re-ran');
    assert.strictEqual(runs.team, baseline.team, 'only the AFFECTED scan re-runs: a rescan is not a rebuild of everything');
  });

  test('closing a watcher cancels the rescan it had queued', { timeout: caseTimeoutMs() }, async (t) => {
    const root = mkTmp('omega-rescan-');
    fs.mkdirSync(path.join(root, 'pages'), { recursive: true });
    await waitForFileEvents();
    const runs = { pages: 0 };
    const watchers = watchRescanTargets([
      { dir: path.join(root, 'pages'), kind: 'rescan', rerun: () => { runs.pages += 1; } },
    ]);
    t.after(() => watchers.forEach((watcher) => watcher.close()));

    // A bare probe over the same dir, armed AFTER the rescan watcher: one file
    // event reaches every handle on the dir in arming order, so the probe firing
    // says the rescan watcher has already queued its debounced re-run. Both are
    // armed before the settle window: a recursive watcher is not listening at once.
    let events = 0;
    const probe = fs.watch(path.join(root, 'pages'), { recursive: true }, () => { events += 1; });
    t.after(() => probe.close());

    await delay(500);
    const baseline = runs.pages;
    const seen = events;

    fs.writeFileSync(path.join(root, 'pages', 'about.md'), '---\npermalink: /about\n---\nabout');
    const deadline = Date.now() + rebuildTimeoutMs();
    for (let lastWriteAt = Date.now(); events === seen && Date.now() < deadline;) {
      await delay(1);
      // A write that predates a stream's own start is never replayed.
      if (Date.now() - lastWriteAt < 2000) continue;
      fs.writeFileSync(path.join(root, 'pages', 'about.md'), '---\npermalink: /about\n---\nabout');
      lastWriteAt = Date.now();
    }
    assert.notStrictEqual(events, seen, 'the write reached the watchers');

    // The dev loop closes these on every config reset and reopens the new union
    // (src/commands/dev.js). A queued re-run surviving the close would fire a
    // capture belonging to a config build that is gone.
    watchers.forEach((watcher) => watcher.close());

    await delay(500);
    assert.strictEqual(runs.pages, baseline, 'a closed watcher never re-runs an orphaned capture');
  });

  test('a missing rescan dir is skipped, not fatal', { timeout: caseTimeoutMs() }, () => {
    const root = mkTmp('omega-rescan-');

    const watchers = watchRescanTargets([
      { dir: path.join(root, '_posts'), kind: 'rescan', rerun: () => {} },
    ]);

    assert.deepStrictEqual(watchers, [], 'a collection dir the brand has not authored yet arms nothing here: Eleventy sees it appear under its input dir and rebuilds');
  });

  test('the first real post ends the samples on the next rebuild: no config reset', { timeout: caseTimeoutMs() }, async (t) => {
    const fixture = target();
    const watch = await startWatch(t, fixture);

    assert.match(watch.page(), /data-post="Sample Post"/, 'a content-less brand blogs the sample corpus');
    const runsAfterFirstBuild = watch.configRuns.count;

    // The first edit after the watch starts gets the re-save nudge: the fresh
    // root's FSEvents stream can still be initializing when this save lands,
    // and a save that predates the stream is never replayed. The nudge stops on
    // the first build event, so a woken-but-stale rebuild still fails.
    const writePost = () => fixture.write('_posts/2026-07-20-first.md', '---\ntitle: My First Post\ntags: posts\n---\nreal words');
    writePost();
    await watch.pageBecomes(/data-post="My First Post"/, 'the real post lands', undefined, writePost);

    assert.doesNotMatch(watch.page(), /data-post="Sample Post"/, 'the sample corpus steps aside the moment the brand owns the collection: the gate is asked at render time');
    assert.strictEqual(watch.configRuns.count, runsAfterFirstBuild, 'the rescan lane NEVER resets the config: content edits stay on the incremental path');
  });
});
