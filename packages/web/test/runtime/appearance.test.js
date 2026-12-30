/**
 * The look of an open page of a website: `omega.appearance` on the real web runtime, beside the
 * buttons that set it (`data-appearance-set`). A page starts as its head's script leaves it, marked
 * already, and the computer is Chrome's `prefers-color-scheme`, changed while the page is open.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, PAGE_CONFIG } = require('@omega.js/web/test');

const { changeMedia } = require('../../dist/vendor/devkit/test/case-page.js');
const { brandPage } = require('../lib/brand-page.js');

const RECORDERS = path.join(__dirname, '..', 'lib', 'page', 'recorders.js');

const BUTTONS = ['light', 'dark', 'system'].map((mode) => `<button type="button" data-appearance-set="${mode}">${mode}</button>`).join('');

/** Runs in the page: its mark, the buttons that are pressed and the saved choice, right after `omega.appearance[method]` when one is named. */
function shown({ omega }, method, ...args) {
  if (method) omega.appearance[method](...args);

  return {
    mark: document.documentElement.getAttribute('data-bs-theme'),
    pressed: Array.from(document.querySelectorAll('[data-appearance-set][aria-pressed="true"]'), ($button) => $button.dataset.appearanceSet),
    saved: omega.appearance.get(),
  };
}

/**
 * An open page of a brand, booted.
 * @param {object} [visit]
 * @param {string} [visit.named] - The brand's `theme.appearance`.
 * @param {string} [visit.computer] - What the visitor's computer says, `light` or `dark`.
 * @param {string} [visit.saved] - What the visitor chose on an earlier visit.
 * @returns {Promise<object>} What `brandPage` answers, with `look(method, ...args)`, what `shown` answers, and
 *   `turn(computer)`, which changes what the computer says, then answers `look()` once the page has heard it.
 */
async function openPage({ named = 'system', computer = 'light', saved } = {}) {
  const opened = await brandPage({
    html: `<html data-bs-theme="${saved ?? computer}"><body>${BUTTONS}</body></html>`,
    media: { 'prefers-color-scheme': computer },
    modules: { recorders: RECORDERS },
  });
  const { call, page } = opened;
  const look = (...act) => call(shown, ...act);

  await call(async ({ omega }, config, choice) => {
    if (choice) omega.storage.set('appearance.preference', choice);
    await omega.initialize(config);
  }, { ...PAGE_CONFIG, theme: { id: 'classy', appearance: named } }, saved ?? null);

  return {
    ...opened,
    look,
    async turn(says) {
      await changeMedia(page, { 'prefers-color-scheme': says });

      return look();
    },
  };
}

describe('runtime-appearance', () => {
  test('a visitor who chose nothing on a brand on `system`: the open page and its buttons turn dark with the computer', async () => {
    const { turn } = await openPage();

    assert.deepStrictEqual(await turn('dark'), { mark: 'dark', pressed: ['dark'], saved: null });
  });

  test('`set(\'dark\')` on a light computer is dark at once and saved, and stays when the computer changes', async () => {
    const { look, turn } = await openPage();
    const dark = { mark: 'dark', pressed: ['dark'], saved: 'dark' };

    assert.deepStrictEqual(await look('set', 'dark'), dark);

    await turn('dark');
    assert.deepStrictEqual(await turn('light'), dark);
  });

  test('`set(\'system\')` after that follows the computer', async () => {
    const { look, turn } = await openPage();
    await look('set', 'dark');

    const marks = [(await look('set', 'system')).mark, (await turn('dark')).mark];

    assert.deepStrictEqual(marks, ['light', 'dark']);
  });

  test('`clear()` shows the look the brand names at once, and presses its button', async () => {
    const { look } = await openPage({ named: 'light', computer: 'dark', saved: 'dark' });

    assert.deepStrictEqual(await look('clear'), { mark: 'light', pressed: ['light'], saved: null });
  });

  test('a word that is no mode is warned of, and neither saved nor shown', async () => {
    const { call, look } = await openPage({ saved: 'dark' });
    await call(({ recorders }) => {
      window.warnings = [];
      recorders.hearConsole(window.warnings, ['warn']);
    });

    assert.deepStrictEqual(await look('set', 'sepia'), { mark: 'dark', pressed: ['dark'], saved: 'dark' });

    const warnings = await call(() => window.warnings);
    assert.strictEqual(warnings.filter((line) => line.includes('sepia')).length, 1, warnings.join('\n'));
  });
});
