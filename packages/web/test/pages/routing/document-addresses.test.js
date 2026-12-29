/**
 * One address, one file: two files of a website with one address stop each verb that would build
 * it, before anything is built, and the line names both files. It holds for the pages and the
 * documents of every collection, the brand's own too.
 *
 * The verbs run as a brand runs them, over a target of the case's own, and the kinds of pairs go
 * through the check a deploy at the brand's root makes. What `omega dev` does with two such files
 * is local-content.test.js's, what `omega deploy` does dispatch.test.js's, and two pages alone
 * permalink-collisions.test.js's.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { stripVTControlCharacters } = require('node:util');
const {
  describe, test, escapeRegex, mkTmp, ownEnv, run, runTestVerb, suiteTimeout, verbEnv, VERB_TIMEOUT, VERB_CASE_TIMEOUT,
} = require('@omega.js/web/test');
const { refuseSharedAddresses } = require('../../../dist/commands/deploy.js');
const { webTarget, CLI_RUN } = require('../../lib/web-target.js');

// Three cases at VERB_CASE_TIMEOUT and six at the kit's own limit
suiteTimeout(1_800_000);

const FIX = 'One address, one file: delete one of them, rename it, or change its permalink.';

/** A post, `top` more lines of its front matter. */
const post = (words, top = '') => `---\nlayout: blueprint/blog/post\n${top}post:\n  title: "One title"\n  description: "A post"\n  id: 701\n  tags: []\n  categories: []\n---\n\n${words}\n`;

/** An update, and a page or a document that names nothing of its own. */
const update = (words) => `---\nlayout: blueprint/updates/update\nupdate:\n  version: "2.0.0"\n  title: "Two"\n  date: 2026-01-10\n---\n\n${words}\n`;
const plain = (words) => `---\nlayout: frontend/core/base\n---\n${words}\n`;

/** Two posts of one title, made on two days in two folders. */
const POSTS = {
  'src/_posts/2026/guest/2026-01-10-one-title.md': post('THE-FIRST'),
  'src/_posts/2026/tech/2026-01-12-one-title.md': post('THE-SECOND'),
};

/** Two updates of one name. */
const UPDATES = {
  'src/_updates/2026-01-10-v2.0.0.md': update('THE-FIRST'),
  'src/_updates/2026-02-10-v2.0.0.md': update('THE-SECOND'),
};

/** The lines of a text that tell of files with one address. */
const collisionsIn = (text) => stripVTControlCharacters(text).split('\n').filter((line) => line.includes('Permalink collision at '));

/** Assert that a line tells of these files, each by its path from `src/`, and what to do. */
function assertNames(line, address, files) {
  assert.match(line, new RegExp(`Permalink collision at ${escapeRegex(address)}(?![\\w/-])`));
  assert.ok(line.includes(`${files.length} files`), line);
  assert.deepStrictEqual(files.map((file) => file.replace('src/', '')).filter((file) => !line.includes(file)), [], line);
  assert.ok(line.includes(FIX), line);
}

describe('two files of a website with one address', () => {
  test('omega build ends with exit code 1 and one line that names both posts, and the last build stays as it is', { timeout: VERB_CASE_TIMEOUT }, () => {
    const built = { 'dist/index.html': 'The site of the last build', 'dist/assets/css/main.css': 'Its styles' };
    const dir = webTarget({ ...POSTS, ...built }, 'web-one-address-');
    const { status, output } = run(process.execPath, [CLI_RUN, 'build'], { cwd: dir, env: verbEnv(), timeout: VERB_TIMEOUT });
    const lines = collisionsIn(output);

    assert.strictEqual(status, 1, output);
    assert.strictEqual(lines.length, 1, output);
    assertNames(lines[0], '/blog/one-title', Object.keys(POSTS));
    assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'dist'), { recursive: true }).sort(), ['assets', 'assets/css', 'assets/css/main.css', 'index.html']);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'dist', 'index.html'), 'utf8'), built['dist/index.html']);
  });

  test('omega test ends in the words of the build, before its first suite', { timeout: VERB_CASE_TIMEOUT }, async () => {
    const suite = 'const { test } = require(\'@omega.js/web/test\');\n\ntest(\'A-SUITE-RAN\', () => {});\n';
    const dir = webTarget({ ...POSTS, 'test/own/own.test.js': suite }, 'web-one-address-');
    const { status, output } = await runTestVerb(CLI_RUN, dir, [], { env: verbEnv(), timeout: VERB_TIMEOUT });
    const lines = collisionsIn(output);

    assert.strictEqual(status, 1, output);
    assert.strictEqual(lines.length, 1, output);
    assertNames(lines[0], '/blog/one-title', Object.keys(POSTS));
    assert.ok(!output.includes('A-SUITE-RAN'), output);
  });

  const PAGE = 'src/pages/blog/one-title.md';
  const [first, second] = Object.keys(POSTS);
  const RECIPES = `{
    brand: { id: 'fixture', name: 'Fixture', url: 'https://fixture.example.com' },
    targets: { web: { type: 'web', collections: { recipes: { field: 'recipe.kind' } } } },
  }`;

  for (const [named, address, files, more] of [
    ['two updates', '/updates/v2.0.0', UPDATES],
    ['a .md and an .html', '/blog/one-title', { [first]: post('THE-FIRST'), [second.replace('.md', '.html')]: post('THE-SECOND') }],
    ['a post and a page', '/blog/one-title', { [first]: post('THE-FIRST'), [PAGE]: plain('THE-SECOND') }],
    ['a permalink that is another post\'s address', '/blog/one-title', { [first]: post('THE-FIRST'), 'src/_posts/2026-01-12-another.md': post('THE-SECOND', 'permalink: /blog/one-title\n') }],
    ['two documents of a brand\'s own collection', '/recipes/bread', { 'src/_recipes/bread.md': plain('THE-FIRST'), 'src/_recipes/baked/bread.md': plain('THE-SECOND') }, { 'config/omega.json5': RECIPES }],
  ]) {
    test(`${named} are refused in one line that names both`, async () => {
      const dir = webTarget({ ...files, ...more }, 'web-one-address-');

      await assert.rejects(async () => refuseSharedAddresses(dir, { env: ownEnv({ OMEGA_HOME: mkTmp('web-one-address-home-') }) }), ({ message }) => {
        assert.strictEqual(collisionsIn(message).length, 1, message);
        assertNames(message, address, Object.keys(files));

        return true;
      });
    });
  }

  test('each address has a line of its own', async () => {
    const dir = webTarget({ ...POSTS, ...UPDATES }, 'web-one-address-');

    await assert.rejects(async () => refuseSharedAddresses(dir, { env: ownEnv({ OMEGA_HOME: mkTmp('web-one-address-home-') }) }), ({ message }) => {
      const lines = collisionsIn(message).sort();
      assert.strictEqual(lines.length, 2, message);
      assertNames(lines[0], '/blog/one-title', Object.keys(POSTS));
      assertNames(lines[1], '/updates/v2.0.0', Object.keys(UPDATES));

      return true;
    });
  });

  test('omega build ends well over posts whose address is written in Liquid, a page of the brand in the place of omega\'s, and a local copy of a post', { timeout: VERB_CASE_TIMEOUT }, () => {
    const liquid = 'permalink: "/news/{{ page.fileSlug }}.html"\n';
    const dir = webTarget({
      'src/_posts/2026-01-10-news-one.md': post('LIQUID-ONE', liquid),
      'src/_posts/2026-01-11-news-two.md': post('LIQUID-TWO', liquid),
      'src/pages/about.md': plain('OUR-OWN-ABOUT'),
      [first]: post('THE-FIRST'),
      [`.omega/local-content/${first}`]: post('A-LOCAL-COPY'),
    }, 'web-one-address-');
    const { status, output } = run(process.execPath, [CLI_RUN, 'build'], { cwd: dir, env: verbEnv(), timeout: VERB_TIMEOUT });
    const page = (name) => fs.readFileSync(path.join(dir, 'dist', `${name}.html`), 'utf8');

    assert.strictEqual(status, 0, output);
    for (const [name, words] of [['news/news-one', /LIQUID-ONE/], ['news/news-two', /LIQUID-TWO/], ['about', /OUR-OWN-ABOUT/], ['blog/one-title', /THE-FIRST/]]) {
      assert.match(page(name), words, name);
    }
  });
});
