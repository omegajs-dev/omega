/**
 * `omega dev` after a burst of saves: the served page shows every one of them, a page
 * saved alone never reads the setup again, and late news of files nobody saved builds
 * nothing. The real verb runs in a process of its own, and every check reads what its
 * server answers. The order the saves come in, and what a build in the middle does to
 * them, is commands/dev/watch-batches.test.js.
 */
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const assert = require('node:assert/strict');
const { describe, test, suiteTimeout } = require('@omega.js/web/test');

const { caseTimeoutMs, rebuildTimeoutMs } = require('../../../lib/timeouts.js');
const { startDevRun, openPage } = require('../../../lib/dev-run.js');
const { CORE_DIR, CLIENT_ENTRY } = require('../../../lib/web-target.js');

// Three cases at caseTimeoutMs(), so a case ends on its own verdict first
suiteTimeout(1_620_000);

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
 * @param {object} [files] - More files of the target.
 * @param {object} [options] - startDevRun's own.
 * @returns {Promise<object>} The run, with its saves and reads.
 */
async function burstSite(t, files = {}, options = {}) {
  const run = await startDevRun(t, {
    [LAYOUT]: layout('BEFORE'),
    ...Object.fromEntries(PAGES.map((file) => [file, page('BEFORE', file)])),
    ...files,
  }, { timeout: caseTimeoutMs(), ...options });

  const html = async (file = PAGE) => (await fetch(new URL(urlOf(file), run.url), { headers: { connection: 'close' } })).text();

  return {
    ...run,
    /** Save files one after the other, `gap` ms apart. */
    async save(files, gap = 0) {
      for (const [file, contents] of Object.entries(files)) {
        fs.writeFileSync(path.join(run.dir, file), contents);
        await delay(gap);
      }
    },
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

    // The hard burst is a page saved just as the layout's batch goes out, or is built: a longer gap
    // between the files each time, so that some burst falls that way.
    for (const gap of [1, 5, 20, 60, 120, 150, 180, 250]) {
      await site.save({ [LAYOUT]: layout(gap), ...Object.fromEntries(PAGES.map((file) => [file, page(gap, file)])) }, gap);
      for (const file of PAGES) await site.shows({ layout: gap, page: gap }, file);
    }
  });

  test('a page saved alone never reads the setup again', { timeout: caseTimeoutMs() }, async (t) => {
    const site = await burstSite(t);
    const before = await site.setup();

    await site.save({ [PAGE]: page('AFTER') });
    await site.shows({ page: 'AFTER' });
    assert.strictEqual(await site.setup(), before, 'the page is built on the setup already read');

    // The contrast: a layout save does read it again, so the stamp is a real signal
    await site.save({ [LAYOUT]: layout('AFTER') });
    await site.shows({ layout: 'AFTER' });
    assert.notStrictEqual(await site.setup(), before, 'a layout save reads the setup again');
  });

  test('late news of every file the run had read at its start builds nothing and reloads no page', { timeout: caseTimeoutMs() }, async (t) => {
    const STYLE = 'src/assets/css/main.scss';
    const SCRIPT = 'src/assets/js/main.js';
    const site = await burstSite(t, {
      [STYLE]: '.toy { color: red; }\n',
      [SCRIPT]: 'export default () => {};\n',
    }, { silent: true });
    const told = await openPage(t, site.url);
    const words = (count) => t.waitFor(() => assert.ok(told.length >= count, `${JSON.stringify(told)}; ${site.dev.output()}`), { timeout: rebuildTimeoutMs() });

    const read = [LAYOUT, ...PAGES, STYLE, SCRIPT].map((file) => path.join(site.dir, file));
    [...read, path.join(CORE_DIR, 'js', 'main.js'), path.join(CORE_DIR, 'css', 'main.scss'), CLIENT_ENTRY].forEach(site.tell);

    // Each word came ahead of these two saves, so a build it caused would reload the page before them,
    // or share the style's and make that a reload
    await site.save({ [STYLE]: '.toy { color: blue; }\n' });
    await words(1);
    await site.save({ [PAGE]: page('AFTER') });
    await words(2);
    await site.shows({ page: 'AFTER', layout: 'BEFORE' });
    assert.deepStrictEqual(told, ['css', 'reload']);
  });
});
