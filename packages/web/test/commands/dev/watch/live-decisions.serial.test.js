/**
 * The rescan lane end to end, in two halves:
 *  1. `watchRescanTargets`, the dev loop's light watch over the recorded
 *     rescan union: a file lands, the affected capture re-runs, nothing resets.
 *  2. The live gate through a REAL Eleventy watch: a brand writes its first
 *     real post and the sample corpus steps aside on the next rebuild, with
 *     no config reset, the incremental contract (rebuild.serial.test.js)
 *     this lane exists to protect.
 * Real files, a real watcher, real written output: the ordering between the
 * user's save and Eleventy's own rebuild is the whole point, and a mock
 * would decide it for us.
 */
const fs = require('node:fs');
const path = require('node:path');
const { setImmediate } = require('node:timers/promises');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, writeLinkedTree, silentWatch } = require('@omega.js/web/test');

const { configureOmega } = require('../../../../dist/index.js');
const { registerTemplateWatchTargets, watchRescanTargets } = require('../../../../dist/commands/dev.js');
const { savesTold } = require('../../../../dist/vendor/devkit/test/saves-told.js');

const { caseTimeoutMs, rebuildTimeoutMs, watchEleventy } = require('../../../lib/timeouts.js');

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
  const writer = (base) => (rel, contents) => {
    const abs = path.join(base, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, contents);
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
    write,
    cleanup: () => process.chdir(cwd),
  };
}

function startWatch(t, fixture) {
  const watchers = [];
  return watchEleventy(t, {
    src: fixture.src,
    out: fixture.out,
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

/** The two content folders of a brand, each watched with a count of its re-runs. It ends with the case. */
function rescans(t) {
  const root = mkTmp('omega-rescan-');
  const runs = { pages: 0, _team: 0 };
  Object.keys(runs).forEach((name) => fs.mkdirSync(path.join(root, name)));
  const watchers = watchRescanTargets(Object.keys(runs).map((name) => ({ dir: path.join(root, name), kind: 'rescan', rerun: () => { runs[name] += 1; } })));
  t.after(() => watchers.forEach((watcher) => watcher.close()));

  const about = path.join(root, 'pages', 'about.md');
  return { runs, watchers, about, saveAbout: () => fs.writeFileSync(about, '---\npermalink: /about\n---\nabout') };
}

describe('live-decisions', () => {
  test('the rescan watcher re-runs the affected capture when its dir changes', { timeout: caseTimeoutMs() }, async (t) => {
    const { runs, saveAbout } = rescans(t);

    saveAbout();
    await t.waitFor(() => assert.ok(runs.pages > 0, 'the pages capture re-ran'), { timeout: rebuildTimeoutMs() });
    await savesTold();
    assert.deepStrictEqual(runs, { pages: 1, _team: 0 }, 'once, and only the AFFECTED scan: a rescan is not a rebuild of everything');
  });

  test('closing a watcher cancels the rescan it had queued', { timeout: caseTimeoutMs() }, async (t) => {
    const system = silentWatch(t);
    const { runs, watchers, about, saveAbout } = rescans(t);

    // At the system's word the file is looked at within the same turn, and the re-run waits out its quiet time
    saveAbout();
    system.tell(about);
    await setImmediate();
    // The dev loop closes these on every config reset and reopens the new union
    // (src/commands/dev.js). A queued re-run surviving the close would fire a
    // capture belonging to a config build that is gone.
    watchers.forEach((watcher) => watcher.close());

    await savesTold();
    assert.deepStrictEqual(runs, { pages: 0, _team: 0 }, 'a closed watcher never re-runs an orphaned capture');
  });

  test('a collection dir the brand has not authored yet re-runs its capture once it is made', { timeout: caseTimeoutMs() }, async (t) => {
    const posts = path.join(mkTmp('omega-rescan-'), '_posts');
    let runs = 0;
    const watchers = watchRescanTargets([{ dir: posts, kind: 'rescan', rerun: () => { runs += 1; } }]);
    t.after(() => watchers.forEach((watcher) => watcher.close()));

    fs.mkdirSync(posts);
    fs.writeFileSync(path.join(posts, '2026-07-20-first.md'), 'real words');
    await t.waitFor(() => assert.ok(runs > 0), { timeout: rebuildTimeoutMs() });
    await savesTold();
    assert.strictEqual(runs, 1);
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
