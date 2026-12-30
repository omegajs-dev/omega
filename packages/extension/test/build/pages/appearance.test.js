// An extension's own pages are light or dark by the rule a website and a desktop app follow, and are
// so before anything is drawn. Each page is what the real `bundle` and `html` tasks made of a scratch
// extension's view, open in a real Chrome, whose `prefers-color-scheme` is what the computer says.

const assert = require('node:assert/strict');
const { describe, test, before, after } = require('@omega.js/extension/test');
const { chromeMissing } = require('../../../dist/vendor/devkit/test/browser.js');
const { changeMedia } = require('../../../dist/vendor/devkit/test/case-page.js');
const { omegaExtension } = require('../../lib/_omega-extension.js');

const VIEWS = ['popup', 'options', 'sidepanel', 'pages'];

// Each view starts with a script that notes the mark, a file, since an extension runs none written inside a page.
const FILES = {
  'dist/note-mark.js': 'window.markAtBody = document.documentElement.getAttribute(\'data-bs-theme\');\n',
  ...Object.fromEntries(VIEWS.map((view) => [`src/views/${view}/index.html`, `<script src="/note-mark.js"></script>\n<h1>${view}</h1>\n`])),
};

/** The config of an extension whose brand names a look. */
const named = (appearance) => JSON.stringify({
  brand: { id: 'scratch', name: 'Scratch' },
  theme: { appearance },
  targets: { extension: { type: 'extension' } },
});

/** Open a view of <extension> on a computer that says <computer>, `light` or `dark`. */
const openView = (t, extension, view, computer) => extension.openPage(t, `views/${view}/index`, { media: { 'prefers-color-scheme': computer } });

/** The mark a view had as its body started. */
const markAtBody = (view) => view.run(() => window.markAtBody);

/** Change what the computer says to an open view, and answer the view's mark once it has heard it. */
async function turn(view, computer) {
  await changeMedia(view.page, { 'prefers-color-scheme': computer });

  return view.run(() => document.documentElement.getAttribute('data-bs-theme'));
}

describe('the look of an extension\'s pages', { skip: chromeMissing(__dirname) }, () => {
  describe('of a brand that names none', () => {
    let extension;
    before(async () => { extension = await omegaExtension({ files: FILES }); });
    after(() => extension?.close());

    test('every kind of page is dark on a dark computer before its first element is read', async (t) => {
      const marks = {};

      for (const view of VIEWS) marks[view] = await markAtBody(await openView(t, extension, view, 'dark'));

      assert.deepStrictEqual(marks, { popup: 'dark', options: 'dark', sidepanel: 'dark', pages: 'dark' });
    });

    test('an open popup changes with the computer, there and back', async (t) => {
      const popup = await openView(t, extension, 'popup', 'dark');

      const marks = [await turn(popup, 'light'), await turn(popup, 'dark')];

      assert.deepStrictEqual(marks, ['light', 'dark']);
    });
  });

  for (const [look, computer] of [['light', 'dark'], ['dark', 'light']]) {
    test(`a brand that names \`${look}\` has a ${look} popup on a ${computer} computer, from the start and after it changes`, async (t) => {
      const extension = await omegaExtension({ files: { ...FILES, 'config/omega.json5': named(look) } });
      t.after(() => extension.close());
      const popup = await openView(t, extension, 'popup', computer);

      const marks = [await markAtBody(popup), await turn(popup, look), await turn(popup, computer)];

      assert.deepStrictEqual(marks, [look, look, look]);
    });
  }
});
