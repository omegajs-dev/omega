/**
 * `watchInBatches` over the real Eleventy: every save is on the page, whatever order the
 * saves came in, and no build starts over another.
 *
 * The watcher is the real one, told to ignore every file, and each case puts the changes in
 * itself (`poke`): the order they come in is the case's own, never the platform's.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, writeTree, silenceConsole, captureConsole, SPAWN_TIMEOUT } = require('@omega.js/web/test');

const { watchInBatches } = require('../../../dist/commands/lib/watch-batches.js');
const { recordBuilds } = require('../../lib/timeouts.js');

// The setup's own files: the layout, and a notice it adds for as long as the file is there
const LAYOUT = 'setup/layout.html';
const NOTICE = 'setup/notice.html';
const PAGE = 'src/page.html';

const layout = (mark) => `<main data-layout="${mark}">{{ content }}</main>`;
const page = (mark) => `---\nlayout: layout.html\npermalink: page.html\n---\n<p data-page="${mark}"></p>`;

// A layout the setup throws on, and what it says then
const BROKEN = 'the setup of this site is broken';

/**
 * One page under one layout, watched. The setup captures the layout as omega's own does, so a
 * page carries a new one only once the setup is read again.
 * @param {object} t - The case's context.
 * @returns {Promise<object>} The site's saves, its builds and what its page holds.
 */
async function watchedSite(t) {
  const Eleventy = require('@11ty/eleventy').default;
  const dir = writeTree({ [LAYOUT]: layout('BEFORE'), [NOTICE]: '<aside data-notice></aside>', [PAGE]: page('BEFORE') }, 'omega-watch-batches-');
  const at = (file) => path.join(dir, file);
  const read = (file) => (fs.existsSync(at(file)) ? fs.readFileSync(at(file), 'utf8') : '');
  let setups = 0;
  let reached = 0;
  let held = null;
  const taken = Promise.withResolvers();

  const elev = new Eleventy(at('src'), at('out'), {
    quietMode: true,
    configPath: false,
    config: (eleventyConfig) => {
      setups += 1;
      if (read(LAYOUT) === BROKEN) throw new Error(BROKEN);
      eleventyConfig.addTemplate('_includes/layout.html', `${read(LAYOUT)}${read(NOTICE)}`);
      eleventyConfig.addWatchTarget(at('setup'), { resetConfig: true });
      eleventyConfig.watchIgnores.add('**');
      // Every build reads its global data once, and stands there for as long as the case holds it
      eleventyConfig.addGlobalData('gate', async () => {
        const hold = held;
        held = null;
        reached += 1;
        await hold?.promise;
      });
    },
  });
  const builds = recordBuilds(elev);

  await elev.init();
  await watchInBatches(elev);
  t.after(() => elev.stopWatch(), { timeout: SPAWN_TIMEOUT });

  // Eleventy queues each file it is handed, then starts its build on a timer
  const { watchManager } = elev;
  const queue = watchManager.addToPendingQueue.bind(watchManager);
  watchManager.addToPendingQueue = (file) => {
    queue(file);
    taken.resolve();
  };

  return {
    setups: () => setups,
    /** Write one file and report it to the watch. */
    save(file, contents) {
      fs.writeFileSync(at(file), contents);
      elev.watcher.poke(at(file), 'change');
    },
    /** Delete one file and report it to the watch. */
    remove(file) {
      fs.rmSync(at(file));
      elev.watcher.poke(at(file), 'unlink');
    },
    /** Once Eleventy has taken the first batch, and before it builds it. */
    taken: () => taken.promise,
    stop: () => elev.stopWatch(),
    /** Hold the next build at its data, until the answer's `resolve()` or, for a build that fails, its `reject()`. */
    holdNextBuild() {
      held = Promise.withResolvers();
      return held;
    },
    /** Wait until a build stands at its data, where a hold holds it, the first build being 1. No build may start over another. */
    async building(build) {
      await t.waitFor(() => assert.strictEqual(reached, build, `build ${build} is running`), { timeout: SPAWN_TIMEOUT });
      assert.strictEqual(builds.state.overlaps, 0, 'never two builds at once');
    },
    /** Wait until the built page carries the marks, and answer it. No build may start over another on the way. */
    async carries(marks) {
      await t.waitFor(() => {
        const html = read('out/page.html');
        for (const [name, mark] of Object.entries(marks)) assert.ok(html.includes(`data-${name}="${mark}"`), `the page carries ${name} ${mark}, got: ${html}`);
      }, { timeout: SPAWN_TIMEOUT });
      assert.strictEqual(builds.state.overlaps, 0, 'never two builds at once');
      return read('out/page.html');
    },
    /** Wait until every build has ended, and answer how many ended in an error. */
    async failed() {
      await t.waitFor(() => assert.strictEqual(builds.state.finished, builds.state.started, 'every build has ended'), { timeout: SPAWN_TIMEOUT });
      return builds.state.failed;
    },
  };
}

describe('watch-batches', () => {
  test('a layout and then a page reported together are both on the page', async (t) => {
    const site = await watchedSite(t);
    const before = site.setups();

    site.save(LAYOUT, layout('AFTER'));
    site.save(PAGE, page('AFTER'));
    await site.carries({ layout: 'AFTER', page: 'AFTER' });
    assert.strictEqual(site.setups(), before + 1, 'the setup was read again, once for the batch');
  });

  test('a layout reported while a page builds is on the page with no further event', async (t) => {
    const site = await watchedSite(t);

    const build = site.holdNextBuild();
    site.save(PAGE, page('AFTER'));
    await site.building(2);
    site.save(LAYOUT, layout('AFTER'));
    build.resolve();
    await site.carries({ layout: 'AFTER', page: 'AFTER' });
  });

  test('a layout reported three times, twice of them during a build, is on the page as last saved', async (t) => {
    const site = await watchedSite(t);

    const first = site.holdNextBuild();
    site.save(LAYOUT, layout('FIRST'));
    await site.building(2);
    site.save(LAYOUT, layout('SECOND'));
    const second = site.holdNextBuild();
    first.resolve();
    await site.building(3);
    site.save(LAYOUT, layout('LAST'));
    second.resolve();
    await site.carries({ layout: 'LAST' });
    assert.strictEqual(await site.failed(), 0, 'no build ended in an error');
  });

  test('a page reported right behind a layout and a deleted setup file waits for their build', async (t) => {
    const site = await watchedSite(t);

    site.save(LAYOUT, layout('AFTER'));
    site.remove(NOTICE);
    // Eleventy has the batch, and its build is still to start: the page is no part of either
    await site.taken();
    site.save(PAGE, page('AFTER'));
    assert.doesNotMatch(await site.carries({ layout: 'AFTER', page: 'AFTER' }), /data-notice/, 'the deleted file is gone from the page');
    // The page has a build of its own, behind theirs
    await site.building(3);
  });

  test('a layout held behind a build that fails is built after it with no further event', async (t) => {
    silenceConsole(t);
    const site = await watchedSite(t);

    const build = site.holdNextBuild();
    site.save(PAGE, page('AFTER'));
    await site.building(2);
    site.save(LAYOUT, layout('AFTER'));
    build.reject(new Error('the data of this build is broken'));
    await site.carries({ layout: 'AFTER', page: 'AFTER' });
    assert.strictEqual(await site.failed(), 1, 'the broken build ended in its error, and it alone');
  });

  // Eleventy ends its watch by itself on such an error, from inside the build the watch waits for
  test('a setup that throws after a save is said, and stopWatch() answers', async (t) => {
    // Eleventy marks this whole process as failed then, and only the process has that mark
    const { exitCode } = process;
    t.after(() => { process.exitCode = exitCode; });
    const said = captureConsole(t, ['error']);
    const site = await watchedSite(t);

    site.save(LAYOUT, BROKEN);
    await t.waitFor(() => assert.ok(said.some((line) => line.includes(BROKEN)), `Eleventy said: ${said.join('\n')}`), { timeout: SPAWN_TIMEOUT });
    let answered = false;
    site.stop().then(() => { answered = true; });
    await t.waitFor(() => assert.strictEqual(answered, true, 'the watch has stopped'), { timeout: SPAWN_TIMEOUT });
  });
});
