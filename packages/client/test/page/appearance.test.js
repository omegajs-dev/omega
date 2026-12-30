/**
 * The look of a page (`modules/appearance.js`), the one rule web, desktop and extension share: what
 * the person chose, else what the brand named, and for `system` what the computer says. Each page is
 * a real one, and the computer is Chrome's `prefers-color-scheme`, changed while the page is open.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, clientPage, SRC } = require('../lib/door.js');
const { SHARED_SCHEMA } = require('@omega.js/config/schema');
const { changeMedia } = require('@omega.js/devkit/test/case-page');
const { APPEARANCES, pickAppearance } = require('../../src/modules/appearance.js');

const modules = { appearance: path.join(SRC, 'modules', 'appearance.js') };

/**
 * An open page that follows each of <modes>, one after the other.
 * @param {string} computer - What the computer says, `light` or `dark`.
 * @param {...string} modes - `light`, `dark` or `system`; none leaves the page to its case.
 * @returns {Promise<{call: Function, mark: Function, turn: Function}>} `mark()` answers the page's mark, and
 *   `turn(computer)` changes what the computer says, then answers the mark once the page has heard it.
 */
async function followed(computer, ...modes) {
  const { call, page } = await clientPage({ modules, media: { 'prefers-color-scheme': computer } });
  const mark = () => call(() => document.documentElement.getAttribute('data-bs-theme'));

  await call(({ appearance }, words) => {
    words.forEach((word) => { appearance.followAppearance(window, () => word); });
  }, modes);

  return {
    call,
    mark,
    async turn(look) {
      await changeMedia(page, { 'prefers-color-scheme': look });

      return mark();
    },
  };
}

describe('appearance', () => {
  test('the choice of a person wins, then the word of the brand, then `system`, and a word that is no mode counts as none', () => {
    const picked = [
      ['dark', 'light'], ['system', 'dark'],
      [null, 'light'], ['sepia', 'dark'],
      [undefined, undefined], ['sepia', 'sepia'],
    ].map(([chosen, named]) => pickAppearance(chosen, named));

    assert.deepStrictEqual(picked, ['dark', 'system', 'light', 'dark', 'system', 'system']);
  });

  test('its modes are the words a brand may write as `theme.appearance`', () => {
    const { enum: words } = SHARED_SCHEMA.find((entry) => entry.path === 'theme.appearance');

    assert.deepStrictEqual([...APPEARANCES].sort(), [...words].sort());
  });

  test('a page on `system` is dark on a dark computer, and light on a light one', async () => {
    const marks = [];

    for (const computer of ['dark', 'light']) marks.push(await (await followed(computer, 'system')).mark());

    assert.deepStrictEqual(marks, ['dark', 'light']);
  });

  test('an open page on `system` changes with the computer, there and back', async () => {
    const { turn } = await followed('dark', 'system');

    const marks = [await turn('light'), await turn('dark')];

    assert.deepStrictEqual(marks, ['light', 'dark']);
  });

  test('a page on `light` is light on a dark computer, and stays so when the computer changes', async () => {
    const { mark, turn } = await followed('dark', 'light');

    const marks = [await mark(), await turn('light'), await turn('dark')];

    assert.deepStrictEqual(marks, ['light', 'light', 'light']);
  });

  test('a page whose `mode()` answers nothing is left alone until it answers a word', async () => {
    const { call, mark, turn } = await followed('light');
    const state = async () => ({ mark: await mark(), painted: await call(() => window.painted) });
    await call(({ appearance }) => {
      window.painted = 0;
      appearance.followAppearance(window, () => window.word, () => { window.painted += 1; });
    });
    const states = [await state()];

    await turn('dark');
    states.push(await state());
    await call(() => { window.word = 'system'; });
    await turn('light');
    states.push(await state());

    assert.deepStrictEqual(states, [{ mark: null, painted: 0 }, { mark: null, painted: 0 }, { mark: 'light', painted: 1 }]);
  });

  test('a page that has no top element yet when it is followed is marked once it has one', async () => {
    const { call } = await followed('dark');

    const marks = await call(({ appearance }) => {
      // An opened document is empty until its first piece is written, as a page is when a preload runs
      document.open();
      const wasEmpty = document.documentElement === null;
      const paint = appearance.followAppearance(window, () => window.word);
      document.write('<!doctype html><html><body></body></html>');
      document.close();
      const read = () => document.documentElement.getAttribute('data-bs-theme');
      const written = read();
      window.word = 'system';
      paint();
      return { wasEmpty, written, painted: read() };
    });

    assert.deepStrictEqual(marks, { wasEmpty: true, written: null, painted: 'dark' });
  });

  test('a page followed twice, as a website\'s is by its head and its main script, changes its mark once', async () => {
    const { call, turn } = await followed('dark', 'system', 'system');
    await call(() => {
      window.changes = 0;
      new MutationObserver((records) => { window.changes += records.length; })
        .observe(document.documentElement, { attributeFilter: ['data-bs-theme'] });
    });

    await turn('light');

    assert.strictEqual(await call(() => window.changes), 1);
  });
});
