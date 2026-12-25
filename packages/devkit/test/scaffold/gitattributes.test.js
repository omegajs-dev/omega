// Tests for src/gitattributes.js: the list of a brand's files that are content, not
// code. Git itself reads the marks, in a scratch repo holding the rendered file at its
// root as a brand's repo does. The files are only named: a mark hangs off the path alone.

const assert = require('node:assert/strict');
const { describe, test, mkTmp, runOk } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const { renderGitattributes, ensureGitattributes } = require('../../src/gitattributes');
const { DEFAULT_MARKER, CUSTOM_MARKER } = require('../../src/merge-line-files');
const { BUILT_IN_COLLECTIONS } = require('../../../web/src/collections');

const CONTENT = 'linguist-documentation';

/** A repo whose root .gitattributes holds `text`. */
function repoWith(text) {
  const root = mkTmp('omega-gitattributes-');
  runOk('git', ['init', '-q'], { cwd: root });
  fs.writeFileSync(path.join(root, '.gitattributes'), text);
  return root;
}

/**
 * What git reads of one mark on each path of a repo.
 * @param {string} root - The repo
 * @param {string[]} paths - Paths in it
 * @param {string} [mark] - The attribute asked for
 * @returns {Object<string, string>} Path to `set`, `unset`, `unspecified`, or the value the mark was given
 */
function marks(root, paths, mark = CONTENT) {
  const fields = runOk('git', ['check-attr', '-z', mark, '--', ...paths], { cwd: root }).split('\0');
  return Object.fromEntries(paths.map((file, at) => [file, fields[at * 3 + 2]]));
}

/** The answer of marks() when git reads the same for every path. */
const each = (paths, answer) => Object.fromEntries(paths.map((file) => [file, answer]));

describe('gitattributes', () => {
  test('posts, team members, updates and alternatives are content, at any depth of their folder', () => {
    const files = ['_posts', '_team', '_updates', '_alternatives']
      .flatMap((folder) => [`targets/web/src/${folder}/first.md`, `targets/web/src/${folder}/2026/spring/second.md`]);

    assert.deepStrictEqual(marks(repoWith(renderGitattributes()), files), each(files, 'set'));
  });

  test('pictures, videos, sounds and fonts are content, in every target and at the brand root', () => {
    const endings = [
      'png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'ico', 'icns', 'psd',
      'mp4', 'webm', 'mov', 'mp3', 'wav', 'ogg', 'm4a',
      'woff', 'woff2', 'ttf', 'otf',
    ];
    const files = ['targets/web/src/assets/images/blog/post-12', 'targets/desktop/src/assets', 'assets/logo']
      .flatMap((folder) => endings.map((ending) => `${folder}/file.${ending}`));

    assert.deepStrictEqual(marks(repoWith(renderGitattributes()), files), each(files, 'set'));
  });

  test('a saved translation is content and generated, in every target', () => {
    const root = repoWith(renderGitattributes());
    const files = ['targets/web/translations/es/pages/index.json', 'targets/extension/translations/fa/messages.json'];

    assert.deepStrictEqual(marks(root, files), each(files, 'set'));
    assert.deepStrictEqual(marks(root, files, 'linguist-generated'), each(files, 'true'));
  });

  test('scripts, styles, layouts, data, settings and workflows stay code', () => {
    const files = [
      'targets/web/src/assets/js/pages/index.js',
      'targets/web/src/assets/css/main.scss',
      'targets/web/src/_layouts/landing.html',
      'targets/web/src/_sections/hero/words.json',
      'targets/web/src/_data/x.json',
      'config/omega.json5',
      'package.json',
      '.github/workflows/web-build.yml',
    ];

    assert.deepStrictEqual(marks(repoWith(renderGitattributes()), files), each(files, 'unspecified'));
  });

  test("a brand's own lines add content and take a file back, and a heal keeps them", () => {
    const own = '**/_recipes/** linguist-documentation\nassets/logo/*.svg -linguist-documentation\n';
    const root = repoWith(`${DEFAULT_MARKER}\n*.retired linguist-documentation\n\n${CUSTOM_MARKER}\n${own}`);

    assert.strictEqual(ensureGitattributes(root), 'healed');

    assert.strictEqual(fs.readFileSync(path.join(root, '.gitattributes'), 'utf8'), `${renderGitattributes()}${own}`);
    assert.deepStrictEqual(marks(root, ['targets/web/src/_recipes/soup.md', 'assets/logo/brandmark.svg', 'assets/logo/brandmark.png']), {
      'targets/web/src/_recipes/soup.md': 'set',
      'assets/logo/brandmark.svg': 'unset',
      'assets/logo/brandmark.png': 'set',
    });
    assert.strictEqual(ensureGitattributes(root), 'present');
  });

  test('every collection @omega.js/web brings has its folder on the list', () => {
    const files = BUILT_IN_COLLECTIONS.map(({ dir }) => `targets/web/src/${dir}/first.md`);

    assert.ok(files.length > 0, 'web names its collections');
    assert.deepStrictEqual(marks(repoWith(renderGitattributes()), files), each(files, 'set'));
  });
});
