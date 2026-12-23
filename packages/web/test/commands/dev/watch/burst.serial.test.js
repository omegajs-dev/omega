/**
 * `omega dev` after a burst of saves: the served page shows every one of them, and a
 * page saved alone never reads the setup again. The real verb runs in a process of its
 * own, and every check reads what its server answers. The order the saves come in, and
 * what a build in the middle does to them, is commands/dev/watch-batches.test.js.
 */
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const assert = require('node:assert/strict');
const { describe, test, suiteTimeout } = require('@omega.js/web/test');

const { caseTimeoutMs, rebuildTimeoutMs, saveUntilHeard } = require('../../../lib/timeouts.js');
const { startDevRun } = require('../../../lib/dev-run.js');

// Two cases at caseTimeoutMs(), so a case ends on its own verdict first
suiteTimeout(1_080_000);

const LAYOUT = 'src/_layouts/burst.html';
const PAGES = ['src/pages/burst-one.html', 'src/pages/burst-two.html', 'src/pages/burst-three.html'];
const [PAGE] = PAGES;
const urlOf = (file) => `/${path.basename(file, '.html')}`;

// `site.time` is set as the setup is read, so it moves only when the setup is read again
const layout = (mark) => `<main data-layout="${mark}" data-setup="{{ site.time }}">{{ content }}</main>\n`;
const page = (mark, file = PAGE) => `---\nlayout: burst.html\npermalink: ${urlOf(file)}\n---\n<p data-page="${mark}">burst</p>\n`;

/**
 * A running `omega dev` over one layout and the pages that use it.
 * @param {object} t - The case's context.
 * @returns {Promise<object>} The run's saves and reads.
 */
async function burstSite(t) {
  const { dir, url, dev } = await startDevRun(t, {
    [LAYOUT]: layout('BEFORE'),
    ...Object.fromEntries(PAGES.map((file) => [file, page('BEFORE', file)])),
  }, { timeout: caseTimeoutMs() });

  const html = async (file = PAGE) => (await fetch(new URL(urlOf(file), url), { headers: { connection: 'close' } })).text();
  // Every file the run was told of, in the order it prints them
  const told = () => [...dev.output().matchAll(/File (?:changed|added): (\S+)$/gm)].map(([, file]) => file);
  // How many files the run had been told of when each file was last written
  const toldBefore = new Map();
  // Whether the run was told of a file since it was last written
  const heard = (file) => told().slice(toldBefore.get(file)).some((name) => name.endsWith(file));

  return {
    told,
    /**
     * Save files one after the other, a few ms apart, and all of them again while the run has not printed
     * a line for each: a busy macOS drops a file's event for good, and a save held behind a build prints
     * only as that build ends. Once each is printed no save is made again, so one served stale fails.
     */
    save: (files, gap = 0) => saveUntilHeard({
      save: async () => {
        for (const [file, contents] of Object.entries(files)) {
          toldBefore.set(file, told().length);
          fs.writeFileSync(path.join(dir, file), contents);
          await delay(gap);
        }
      },
      heard: () => Object.keys(files).every(heard),
      message: Object.keys(files).join(', '),
    }),
    /** Wait until the page a file is served at carries every mark. */
    async shows(marks, file = PAGE) {
      await t.waitFor(async () => {
        const served = await html(file);
        for (const [name, mark] of Object.entries(marks)) assert.ok(served.includes(`data-${name}="${mark}"`), `${urlOf(file)} shows ${name} ${mark}, got: ${served}`);
      }, { timeout: rebuildTimeoutMs(), interval: 100 });
    },
    /** When the setup behind the served page was read. */
    setup: async () => (await html()).match(/data-setup="([^"]+)"/)[1],
  };
}

describe('omega dev after a burst of saves', () => {
  test('a layout and then a page saved in one burst are both on the page', { timeout: caseTimeoutMs() }, async (t) => {
    const site = await burstSite(t);

    // The platform hands the files of a burst over in an order of its own, and the hard one is a page
    // heard right behind the layout: a few ms more between the files each time, so that some burst
    // comes that way.
    for (const gap of [1, 2, 3, 4, 5, 6, 7, 8]) {
      await site.save({ [LAYOUT]: layout(gap), ...Object.fromEntries(PAGES.map((file) => [file, page(gap, file)])) }, gap);
      for (const file of PAGES) await site.shows({ layout: gap, page: gap }, file);
    }
  });

  test('a page saved alone never reads the setup again', { timeout: caseTimeoutMs() }, async (t) => {
    const site = await burstSite(t);
    const deadline = Date.now() + rebuildTimeoutMs();
    const land = async (mark) => {
      await site.save({ [PAGE]: page(mark) });
      await site.shows({ page: mark });
      return site.setup();
    };
    let round = 0;
    let others;
    let before;
    let after;

    // The platform can report a file written before the run late, and that one may read the setup
    // again: only a round built on the page alone is judged.
    do {
      round += 1;
      const from = site.told().length;
      before = await land(`${round}-ONE`);
      after = await land(`${round}-TWO`);
      others = site.told().slice(from).filter((file) => !file.endsWith(PAGE));
    } while (others.length && Date.now() < deadline);
    assert.deepStrictEqual(others, [], 'a round was built on the page alone');
    assert.strictEqual(after, before, 'the page is built on the setup already read');

    // The contrast: a layout save does read it again, so the stamp is a real signal
    await site.save({ [LAYOUT]: layout('AFTER') });
    await site.shows({ layout: 'AFTER' });
    assert.notStrictEqual(await site.setup(), before, 'a layout save reads the setup again');
  });
});
