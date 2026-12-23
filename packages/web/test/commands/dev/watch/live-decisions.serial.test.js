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

const { caseTimeoutMs, rebuildTimeoutMs, saveUntilHeard, waitForFileEvents, watchEleventy } = require('../../../lib/timeouts.js');

// Well past the rescan lane's own debounce: a re-run queued before a stretch this long has run.
const SETTLE_MS = 500;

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
    return abs;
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

function startWatch(t, fixture) {
  const watchers = [];
  return watchEleventy(t, {
    src: fixture.src,
    out: fixture.out,
    files: [...fixture.files],
    cleanup: () => {
      watchers.forEach((watcher) => watcher.close());
      fixture.cleanup();
    },
    config: (eleventyConfig) => {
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
}

/**
 * What a bare recursive watch over a dir hears, file by file. Armed after the rescan
 * watcher of the same dir, it hears each event right behind it: an event the probe
 * holds has already queued that watcher's debounced re-run.
 * @param {object} t - the case's context
 * @param {string} dir
 * @returns {string[]} the names heard, filled as they come
 */
function probeDir(t, dir) {
  const heard = [];
  const probe = fs.watch(dir, { recursive: true }, (event, file) => { heard.push(file); });
  t.after(() => probe.close());
  return heard;
}

/**
 * Empty the probes once they have heard nothing for a whole stretch. Arming a recursive
 * watcher on macOS costs an event on the dir itself, seconds late on a busy machine,
 * so a baseline taken on a bare delay can have a re-run still to come.
 * @param {string[][]} probes
 * @returns {Promise<void>}
 */
async function settle(...probes) {
  const deadline = Date.now() + rebuildTimeoutMs();
  do {
    probes.forEach((heard) => { heard.length = 0; });
    await delay(SETTLE_MS);
  } while (probes.some((heard) => heard.length) && Date.now() < deadline);
  assert.deepStrictEqual(probes.flat(), [], 'the watched dirs went still');
}

/** Save the page both rescan cases write, until `heard()`. A look every millisecond stays inside the debounce. */
const saveAbout = (root, heard) => saveUntilHeard({
  save: () => fs.writeFileSync(path.join(root, 'pages', 'about.md'), '---\npermalink: /about\n---\nabout'),
  heard,
  message: 'the write reached the watchers',
  pollMs: 1,
});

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
    const pages = probeDir(t, path.join(root, 'pages'));
    const team = probeDir(t, path.join(root, '_team'));

    // The DELTA from a settled baseline is what the save caused, once a round heard the save and
    // nothing else: an event late on either dir re-runs that dir's capture by its own right.
    const deadline = Date.now() + rebuildTimeoutMs();
    let baseline;
    let others;
    do {
      await settle(pages, team);
      baseline = { ...runs };
      await saveAbout(root, () => runs.pages !== baseline.pages);
      others = [...pages.filter((file) => file !== 'about.md'), ...team];
    } while (others.length && Date.now() < deadline);
    assert.deepStrictEqual(others, [], 'a round heard the save alone');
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

    const pages = probeDir(t, path.join(root, 'pages'));

    await settle(pages);
    const baseline = runs.pages;
    // Whatever the probe hears first has queued a re-run, which is all this case needs
    await saveAbout(root, () => pages.length > 0);

    // The dev loop closes these on every config reset and reopens the new union
    // (src/commands/dev.js). A queued re-run surviving the close would fire a
    // capture belonging to a config build that is gone.
    watchers.forEach((watcher) => watcher.close());

    await delay(SETTLE_MS);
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

    assert.match(watch.page('blog.html'), /data-post="Sample Post"/, 'a content-less brand blogs the sample corpus');

    const { batches } = await watch.edit({
      save: (mark) => [fixture.write('_posts/2026-07-20-first.md', `---\ntitle: ${mark}\ntags: posts\n---\nreal words`)],
      shows: (mark) => new RegExp(`data-post="${mark}"`),
      file: 'blog.html',
      message: 'the real post lands',
    });

    assert.doesNotMatch(watch.page('blog.html'), /data-post="Sample Post"/, 'the sample corpus steps aside the moment the brand owns the collection: the gate is asked at render time');
    assert.deepStrictEqual(batches.filter((batch) => batch.configRuns), [], 'the rescan lane NEVER resets the config: content edits stay on the incremental path');
  });
});
