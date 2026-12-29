/**
 * The posts a local backend keeps in a website's `.omega/local-content/`: the local website shows
 * them beside its own, a changed copy in place of the post it copies, and a production build ships
 * none of them. Of two files with one address, the website's own too, the one saved last is shown.
 *
 * The real `omega dev` and `omega build`, or the engine alone where a case is about one build,
 * each over a temp target of its own.
 */
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const sharp = require('sharp');
const assert = require('node:assert/strict');
const {
  describe, test, before, runOk, suiteTimeout, verbEnv, writeTree, VERB_TIMEOUT, VERB_CASE_TIMEOUT,
} = require('@omega.js/web/test');
const { buildSite, BARE } = require('../../lib/build.js');
const { startDevRun } = require('../../lib/dev-run.js');
const { caseTimeoutMs, rebuildTimeoutMs } = require('../../lib/timeouts.js');
const { webTarget, CLI_RUN } = require('../../lib/web-target.js');

// Four cases at caseTimeoutMs(), three at VERB_CASE_TIMEOUT and two at the kit's own limit, so a
// case ends on its own verdict first
suiteTimeout(3_300_000);

const KEPT = '.omega/local-content';
const BARE_DATA = JSON.parse(fs.readFileSync(path.join(BARE, 'site-data.json'), 'utf8'));

/** A post as the backend writes one. Its text is one word, so a page that has it is easy to tell. */
const post = ({ title, id, body }) => `---\nlayout: blueprint/blog/post\n\npost:\n  title: "${title}"\n  description: "A post about ${title}"\n  author: ada\n  id: ${id}\n  tags: []\n  categories: []\n---\n\n${body}\n`;

/** Two posts of the website's own. */
const OWN = {
  'src/_posts/2026/guest/2026-01-10-changed-before.md': post({ title: 'Changed before', id: 501, body: 'OWN-WORDS-ONE' }),
  'src/_posts/2026/guest/2026-01-09-changed-meanwhile.md': post({ title: 'Changed meanwhile', id: 502, body: 'OWN-WORDS-TWO' }),
};

/** A post that is only on this computer, and where its two pictures lie. */
const LOCAL_POST = 'src/_posts/2026/guest/2026-01-14-only-here.md';
const LOCAL_TEXT = post({ title: 'Only here', id: 601, body: 'LOCAL-WORDS\n\n![A map](@post/a-map.jpg)' });
const PICTURES = 'src/assets/images/blog/post-601';

/** Files as they lie in the folder of the local posts. */
const kept = (files) => Object.fromEntries(Object.entries(files).map(([file, content]) => [`${KEPT}/${file}`, content]));

/** Three posts with one address: the website's own, and two made on this computer, in two folders on two days. */
const TWINS = {
  own: 'src/_posts/2026/guest/2026-01-10-one-title.md',
  another: `${KEPT}/src/_posts/2026/guest/2026-01-20-one-title.md`,
  third: `${KEPT}/src/_posts/2026/tech/2026-01-12-one-title.md`,
};
const twin = (body) => post({ title: 'One title', id: 701, body });

/** How many lines a run printed that name both files. */
const linesNaming = (dev, ...files) => dev.output().split('\n').filter((line) => files.every((file) => line.includes(file))).length;

/** What a run's website says at an address, and every address of its blog, in name order. */
const readerOf = (url) => ({
  page: async (address) => (await fetch(new URL(address, url))).text(),
  status: async (address) => (await fetch(new URL(address, url))).status,
  posts: async () => (await (await fetch(new URL('/blog/index.json', url))).json()).map((entry) => entry.url).sort(),
});

describe('the local posts of a website', () => {
  let pictures;

  before(async () => {
    const photo = sharp({ create: { width: 64, height: 48, channels: 3, background: '#3c3cc8' } });
    // The main one is a .png: a page names it so only when it finds the file, and else a .jpg
    pictures = kept({ [`${PICTURES}/only-here.png`]: await photo.clone().png().toBuffer(), [`${PICTURES}/a-map.jpg`]: await photo.clone().jpeg().toBuffer() });
  });

  test('omega dev shows one with its pictures, and the sample posts of a website with no post of its own stay', { timeout: VERB_CASE_TIMEOUT }, async (t) => {
    const { url, dev } = await startDevRun(t, { ...pictures, ...kept({ [LOCAL_POST]: LOCAL_TEXT }) });
    const { page, status, posts } = readerOf(url);

    const local = await page('/blog/only-here');
    assert.match(local, /LOCAL-WORDS/, dev.output());
    const named = [...new Set(local.match(/\/assets\/images\/blog\/post-601\/[^"'\s,?#)]+/g))];
    assert.deepStrictEqual(['only-here.png', 'a-map.jpg'].filter((name) => !named.some((address) => address.endsWith(`/${name}`))), [], `the page names both: ${named.join(' ')}`);
    for (const address of named) assert.strictEqual(await status(address), 200, address);

    const listed = await posts();
    assert.deepStrictEqual(['/blog/only-here', '/blog/welcome-to-the-blog'].filter((address) => !listed.includes(address)), [], listed.join(' '));
  });

  test('omega dev shows a changed copy once, in place of the post it copies, there before the start or written while it runs', { timeout: caseTimeoutMs() }, async (t) => {
    const [early, late] = Object.keys(OWN);
    const { dir, url, dev } = await startDevRun(t, {
      ...OWN,
      ...kept({ [early]: post({ title: 'Changed before', id: 501, body: 'COPY-WORDS-ONE' }) }),
    }, { timeout: caseTimeoutMs() });
    const { page, posts } = readerOf(url);

    const copy = await page('/blog/changed-before');
    assert.match(copy, /COPY-WORDS-ONE/, dev.output());
    assert.doesNotMatch(copy, /OWN-WORDS-ONE/);
    assert.deepStrictEqual(await posts(), ['/blog/changed-before', '/blog/changed-meanwhile']);

    assert.match(await page('/blog/changed-meanwhile'), /OWN-WORDS-TWO/);
    jetpack.write(path.join(dir, KEPT, late), post({ title: 'Changed meanwhile', id: 502, body: 'COPY-WORDS-TWO' }));

    await t.waitFor(async () => assert.match(await page('/blog/changed-meanwhile'), /COPY-WORDS-TWO/, dev.output()), { timeout: rebuildTimeoutMs() });
    assert.deepStrictEqual(await posts(), ['/blog/changed-before', '/blog/changed-meanwhile']);
  });

  test('the first one written while omega dev runs shows with its picture and no restart, and so does a change of it', { timeout: caseTimeoutMs() }, async (t) => {
    const { dir, url, dev } = await startDevRun(t, {}, { timeout: caseTimeoutMs() });
    const { page, status } = readerOf(url);

    // The order a save writes them in: the pictures, then the post
    for (const [file, content] of Object.entries(pictures)) jetpack.write(path.join(dir, file), content);
    jetpack.write(path.join(dir, KEPT, LOCAL_POST), LOCAL_TEXT);

    await t.waitFor(async () => assert.match(await page('/blog/only-here'), /LOCAL-WORDS/, dev.output()), { timeout: rebuildTimeoutMs() });
    await t.waitFor(async () => assert.strictEqual(await status('/assets/images/blog/post-601/only-here.png'), 200, dev.output()), { timeout: rebuildTimeoutMs() });

    jetpack.write(path.join(dir, KEPT, LOCAL_POST), post({ title: 'Only here', id: 601, body: 'EDITED-WORDS' }));

    await t.waitFor(async () => assert.match(await page('/blog/only-here'), /EDITED-WORDS/, dev.output()), { timeout: rebuildTimeoutMs() });
  });

  test('of posts with one address a running omega dev shows the one saved last, names it and the one that steps aside, and every other post still answers', { timeout: caseTimeoutMs() }, async (t) => {
    const { dir, url, dev } = await startDevRun(t, { ...OWN, [TWINS.own]: twin('OWN-TWIN') }, { timeout: caseTimeoutMs() });
    const { page, posts } = readerOf(url);
    const save = (file, content) => jetpack.write(path.join(dir, file), content);
    const shows = (words) => t.waitFor(async () => assert.match(await page('/blog/one-title'), words, dev.output()), { timeout: rebuildTimeoutMs() });

    assert.match(await page('/blog/one-title'), /OWN-TWIN/, dev.output());

    save(TWINS.another, twin('ANOTHER-DAY'));
    await shows(/ANOTHER-DAY/);
    assert.ok(linesNaming(dev, TWINS.own, TWINS.another), dev.output());

    // Its date is the earlier one: the time it is saved counts, never the day in its name
    save(path.join(KEPT, LOCAL_POST), LOCAL_TEXT);
    save(TWINS.third, twin('THIRD-TWIN'));
    await shows(/THIRD-TWIN/);
    assert.ok(linesNaming(dev, TWINS.another, TWINS.third), dev.output());

    save(TWINS.own, twin('OWN-SAVED-AGAIN'));
    await shows(/OWN-SAVED-AGAIN/);
    assert.match(await page('/blog/only-here'), /LOCAL-WORDS/, dev.output());
    assert.deepStrictEqual(await posts(), ['/blog/changed-before', '/blog/changed-meanwhile', '/blog/one-title', '/blog/only-here']);
  });

  test('omega dev starts with posts of one address in its folders: the one saved last is shown, with one line for each that steps aside', { timeout: VERB_CASE_TIMEOUT }, async (t) => {
    const dir = webTarget({ ...OWN, [TWINS.own]: twin('OWN-TWIN'), [TWINS.another]: twin('ANOTHER-DAY'), [TWINS.third]: twin('THIRD-TWIN') }, 'web-local-content-');
    // Saved in this order, an hour apart
    [TWINS.another, TWINS.own, TWINS.third].forEach((file, hour) => {
      const saved = Date.UTC(2026, 0, 21, hour) / 1000;
      fs.utimesSync(path.join(dir, file), saved, saved);
    });

    const { url, dev } = await startDevRun(t, {}, { dir });
    const { page, posts } = readerOf(url);

    assert.match(await page('/blog/one-title'), /THIRD-TWIN/, dev.output());
    assert.deepStrictEqual(await posts(), ['/blog/changed-before', '/blog/changed-meanwhile', '/blog/one-title']);
    assert.deepStrictEqual([TWINS.own, TWINS.another].map((aside) => linesNaming(dev, aside, TWINS.third)), [1, 1], dev.output());
  });

  test('of two files of the website\'s own with one address, and no local one, omega dev shows the one saved last and names both in one line, for two updates as for two posts', { timeout: caseTimeoutMs() }, async (t) => {
    const second = 'src/_posts/2026/tech/2026-01-12-one-title.md';
    const update = (body) => `---\nlayout: blueprint/updates/update\nupdate:\n  version: "2.0.0"\n  title: "Two"\n  date: 2026-01-10\n---\n\n${body}\n`;
    const updates = ['src/_updates/2026-01-10-v2.0.0.md', 'src/_updates/2026-02-10-v2.0.0.md'];
    const dir = webTarget({ ...OWN, [TWINS.own]: twin('FIRST-TWIN'), [second]: twin('SECOND-TWIN'), [updates[0]]: update('FIRST-UPDATE'), [updates[1]]: update('SECOND-UPDATE') }, 'web-local-content-');
    // The first of each pair is saved an hour after the second
    [second, updates[1], TWINS.own, updates[0]].forEach((file, index) => {
      const saved = Date.UTC(2026, 0, 21, Math.floor(index / 2)) / 1000;
      fs.utimesSync(path.join(dir, file), saved, saved);
    });

    const { url, dev } = await startDevRun(t, {}, { dir, timeout: caseTimeoutMs() });
    const { page, posts } = readerOf(url);

    assert.match(await page('/blog/one-title'), /FIRST-TWIN/, dev.output());
    assert.match(await page('/updates/v2.0.0'), /FIRST-UPDATE/, dev.output());
    assert.deepStrictEqual([linesNaming(dev, TWINS.own, second), linesNaming(dev, ...updates)], [1, 1], dev.output());
    assert.deepStrictEqual(await posts(), ['/blog/changed-before', '/blog/changed-meanwhile', '/blog/one-title']);
    assert.match(await page('/blog/changed-before'), /OWN-WORDS-ONE/, dev.output());

    jetpack.write(path.join(dir, second), twin('SECOND-SAVED-AGAIN'));
    await t.waitFor(async () => assert.match(await page('/blog/one-title'), /SECOND-SAVED-AGAIN/, dev.output()), { timeout: rebuildTimeoutMs() });
  });

  test('a local post with the address of a sample post is shown in its place, and the other samples stay', async () => {
    const dir = writeTree({ 'src/pages/hello.md': 'Hello', ...kept({ 'src/_posts/2026/guest/2026-01-14-welcome-to-the-blog.md': twin('LOCAL-WORDS') }) }, 'web-local-content-');
    const pages = await buildSite(path.join(dir, 'src'), BARE_DATA, {}, 'local-sample');

    assert.match(pages.get('/blog/welcome-to-the-blog'), /LOCAL-WORDS/);
    assert.ok(pages.has('/blog/shipping-week-notes'), [...pages.keys()].join(' '));
  });

  test('posts whose addresses are written in Liquid keep their own, one with a local copy too', async () => {
    const liquid = (words) => twin(words).replace('---\n', '---\npermalink: "/news/{{ page.fileSlug }}.html"\n');
    const [one, two] = ['src/_posts/2026-01-10-news-one.md', 'src/_posts/2026-01-11-news-two.md'];
    const dir = writeTree({ [one]: liquid('OWN-WORDS-ONE'), [two]: liquid('OWN-WORDS-TWO'), ...kept({ [one]: liquid('COPY-WORDS-ONE') }) }, 'web-local-content-');
    const pages = await buildSite(path.join(dir, 'src'), BARE_DATA, {}, 'local-liquid');

    assert.match(pages.get('/news/news-one'), /COPY-WORDS-ONE/);
    assert.match(pages.get('/news/news-two'), /OWN-WORDS-TWO/);
  });

  test('omega build ships no page, no feed line and no picture of them, and the post a copy changes as it is', { timeout: VERB_CASE_TIMEOUT }, () => {
    const [changed] = Object.keys(OWN);
    const dir = webTarget({
      ...OWN,
      ...pictures,
      ...kept({ [LOCAL_POST]: LOCAL_TEXT, [changed]: post({ title: 'Changed before', id: 501, body: 'COPY-WORDS-ONE' }) }),
    }, 'web-local-content-');
    runOk(process.execPath, [CLI_RUN, 'build'], { cwd: dir, env: verbEnv(), timeout: VERB_TIMEOUT });

    const dist = path.join(dir, 'dist');
    const files = fs.readdirSync(dist, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map(({ parentPath, name }) => path.join(parentPath, name));
    const holding = (words) => files.filter((file) => fs.readFileSync(file).includes(words)).map((file) => path.relative(dist, file));

    assert.notDeepStrictEqual(holding('OWN-WORDS-ONE'), [], 'the website\'s own post ships');
    assert.deepStrictEqual(['LOCAL-WORDS', 'COPY-WORDS-ONE', 'only-here', 'post-601'].flatMap(holding), []);
    assert.deepStrictEqual(files.filter((file) => /only-here|post-601|a-map/.test(path.relative(dist, file))), []);
  });
});
