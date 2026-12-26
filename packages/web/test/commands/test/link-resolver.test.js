/**
 * The built-output link check:
 * `omega test` and a deploy read every internal link and picture a built page
 * emits and ask whether the thing on the other end exists.
 *
 * The dist trees here are written to disk for real — the check's whole job is
 * to resolve URLs against files, so a mocked filesystem would prove nothing
 * about the contract it enforces.
 */
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/web/test');
const jetpack = require('fs-jetpack');

const {
  checkDistLinks,
  linkFindings,
  loadLinkExceptions,
  EXCEPTIONS_FILE,
} = require('../../../dist/link-resolver.js');
const { linkCheckFailures } = require('../../../dist/test/smoke.js');
const { TEMPLATE_KIT } = require('../../lib/web-target.js');
const { buildImageHtml } = require(path.join(TEMPLATE_KIT, 'tags', 'media.js'));

/** A target root with a `dist/` written from `{ relativePath: contents }`. */
function tmpTarget(dist) {
  const root = mkTmp('omega-links-');
  const out = path.join(root, 'dist');
  for (const [file, contents] of Object.entries(dist)) {
    jetpack.write(path.join(out, file), contents);
  }
  return { root, out };
}

const page = (...links) => `<html><body>${links.map((l) => `<a href="${l}">x</a>`).join('')}</body></html>`;

/** The shape a healthy build has: every link lands on something it wrote. */
const CLEAN = {
  'index.html': page('/', '/about', '/blog', '/dashboard/account', 'https://example.com', 'mailto:a@b.c', '#top'),
  'about.html': `<html><head><link href="/assets/css/site.css"><script src="/assets/js/app.js"></script></head><body>${page('/')}</body></html>`,
  'blog/index.html': page('/', '/about/'),
  'dashboard/account.html': page('../about', './account', '/dashboard/account?tab=1'),
  'assets/css/site.css': 'body{}',
  'assets/js/app.js': '// app',
};

/** A page of a site served under `/repo`, as a build with that base path stamps it. */
const mount = (html) => html.replace('<html>', '<html data-omega-path-prefix="/repo">');

const body = (...markup) => `<html><body>${markup.join('')}</body></html>`;

// What an image shows until the late loader gives it its picture
const BLANK = 'data:image/gif;base64,R0lGOD';
const late = (value) => `<img data-lazy="${value}" src="${BLANK}" alt="">`;

// One picture as omega's own picture tag writes it, and the eight files the build makes of it
const COVER = buildImageHtml('/assets/images/cover.png', { alt: 'The cover' });
const COVER_FILES = Object.fromEntries(['cover-320px', 'cover-640px', 'cover-1024px', 'cover']
  .flatMap((name) => [`assets/images/${name}.png`, `assets/images/${name}.webp`])
  .map((file) => [file, 'pixels']));

/** What the check names in a dist written from `{ relativePath: contents }`. */
const offendersOf = (dist, exceptions = {}) => checkDistLinks({ distDir: tmpTarget(dist).out, exceptions }).offenders;

describe('link-resolver', () => {
  test('a dead internal link in the built dist fails the check', () => {
    const { out } = tmpTarget({ ...CLEAN, 'index.html': page('/', '/about', '/spotify') });

    const result = checkDistLinks({ distDir: out });

    assert.deepStrictEqual(result.offenders, ['/spotify (linked from index.html)']);
    assert.deepStrictEqual(result.stale, []);
  });

  test('the same dist without the dead link passes clean, with ZERO exceptions', () => {
    const { out } = tmpTarget(CLEAN);

    const result = checkDistLinks({ distDir: out });

    assert.deepStrictEqual(result.offenders, [], 'a healthy build needs no exception list');
    assert.deepStrictEqual(result.stale, []);
    assert.strictEqual(result.pageCount, 4, 'every html page was read: an empty walk would pass vacuously');
  });

  test('the URL contract: foo.html, foo/index.html, assets as-is, relative values', () => {
    const { out } = tmpTarget({
      ...CLEAN,
      // `/blog` is served by blog/index.html; `/assets/...` is the file itself;
      // `../about` resolves from dashboard/. All four already pass in CLEAN, so
      // the proof is that each one FAILS the moment its target is gone.
      'gaps.html': page('/blog/missing', '/assets/js/missing.js', 'nope', '/dashboard'),
    });

    const result = checkDistLinks({ distDir: out });

    assert.deepStrictEqual(result.offenders, [
      '/assets/js/missing.js (linked from gaps.html)',
      '/blog/missing (linked from gaps.html)',
      // A directory is not a page: dist/dashboard/ exists, dashboard.html does not.
      '/dashboard (linked from gaps.html)',
      '/nope (linked from gaps.html)',
    ]);
  });

  test('an exception excuses its own source page only', () => {
    const { out } = tmpTarget({
      ...CLEAN,
      'admin.html': page('/admin/notifications/new'),
      'brand-page.html': page('/admin/notifications/new'),
    });

    const declared = checkDistLinks({
      distDir: out,
      exceptions: { 'admin.html': ['/admin/notifications/new'] },
    });

    // Same dead URL, an undeclared page: a brand page never rides on a
    // framework-owned gap.
    assert.deepStrictEqual(declared.offenders, ['/admin/notifications/new (linked from brand-page.html)']);
    assert.deepStrictEqual(declared.stale, []);

    const both = checkDistLinks({
      distDir: out,
      exceptions: { 'admin.html': ['/admin/notifications/new'], 'brand-page.html': ['/admin/notifications/new'] },
    });
    assert.deepStrictEqual(both.offenders, []);
  });

  test('a declared exception that has started resolving is reported, not ignored', () => {
    const { root, out } = tmpTarget(CLEAN);

    // An exception left standing over a fixed link masks the next break at
    // that URL, so the list has to shrink when the break is fixed.
    const result = checkDistLinks({
      distDir: out,
      exceptions: { 'index.html': ['/about'], 'blog/index.html': ['/gone', '/about'] },
    });

    assert.deepStrictEqual(result.offenders, []);
    assert.deepStrictEqual(result.stale, [
      'blog/index.html → /about',
      // Declared for blog/index.html, but that page does not emit it at all.
      'blog/index.html → /gone',
      'index.html → /about',
    ]);

    // `true` excuses every link of its page, and this page has no dead one left
    jetpack.write(path.join(root, EXCEPTIONS_FILE), { 'about.html': { links: true } });
    const { dead, stale } = linkFindings({ distDir: out, targetRoot: root });

    assert.deepStrictEqual(dead, []);
    assert.strictEqual(stale.length, 1, `one line for the one entry, got ${JSON.stringify(stale)}`);
    assert.ok(stale[0].includes(EXCEPTIONS_FILE) && stale[0].includes('about.html'), `it names the file and the page, got ${stale[0]}`);
  });

  test('the exception list is a conventional file: absent is empty, malformed is loud', () => {
    const { root } = tmpTarget(CLEAN);
    assert.deepStrictEqual(loadLinkExceptions(root), {}, 'no file = no exceptions, the state a brand should be in');

    jetpack.write(path.join(root, EXCEPTIONS_FILE), { 'admin.html': ['/admin/notifications/new'] });
    assert.deepStrictEqual(loadLinkExceptions(root), { 'admin.html': ['/admin/notifications/new'] });

    // A shape the check cannot read must never degrade into "no exceptions":
    // that would silently turn the declared list off.
    jetpack.write(path.join(root, EXCEPTIONS_FILE), { 'admin.html': '/one-link' });
    assert.throws(() => loadLinkExceptions(root), { message: /must be an object of/ });
  });

  test('an href DISPLAYED as escaped code is not a link the page emits', () => {
    // The section gallery prints a variant's args as a copyable `<pre><code>`
    // block: a demo variant carrying markup with a link must not have its escaped
    // `href=` read as a real anchor and reported unresolvable, or the variant has
    // to be authored as a <button> to pass.
    const { out } = tmpTarget({
      ...CLEAN,
      'gallery.html': '<html><body>'
        + '<pre class="border rounded"><code>{ "content": "&lt;a href=&quot;/nowhere&quot;&gt;Apply theme&lt;/a&gt;" }</code></pre>'
        + '</body></html>',
      // The same URL in a REAL anchor is still the failure it always was.
      'real.html': page('/nowhere'),
    });

    assert.deepStrictEqual(checkDistLinks({ distDir: out }).offenders, [
      '/nowhere (linked from real.html)',
    ]);
  });

  test('an href inside a SINGLE-quoted attribute value is not a link the page emits', () => {
    // A brand hands structured content to client JS in a data attribute, `escape`
    // writes the inner quotes as &quot;, and the minifier emits the attribute
    // single-quoted with those quotes decoded back. The raw text then holds
    // ` href=\"`, which a quote-blind scan reads as a dead link to `\`.
    const { out } = tmpTarget({
      ...CLEAN,
      'facts.html': '<html><body>'
        + '<form data-fun-facts=\'[\n  "Did you know we have a <a href=\\"/discord\\" target=\\"_blank\\">Discord</a>?"\n]\'></form>'
        + '</body></html>',
      // The same page's REAL links still resolve on their own merits.
      'linked.html': page('/about', '/nowhere'),
    });

    assert.deepStrictEqual(checkDistLinks({ distDir: out }).offenders, [
      '/nowhere (linked from linked.html)',
    ]);
  });

  test('a single-quoted attribute never hides the links around it', () => {
    // The quote-aware parse skips the whole value, so an anchor AFTER a
    // single-quoted attribute is read exactly as before.
    const { out } = tmpTarget({
      ...CLEAN,
      'mixed.html': '<html><body>'
        + '<form data-facts=\'["see <a href=\\"/discord\\">discord</a>"]\'></form>'
        + '<a href=\'/single-quoted-gone\'>x</a>'
        + '<a href="/double-quoted-gone">y</a>'
        + '</body></html>',
    });

    assert.deepStrictEqual(checkDistLinks({ distDir: out }).offenders, [
      '/double-quoted-gone (linked from mixed.html)',
      '/single-quoted-gone (linked from mixed.html)',
    ]);
  });

  test('the exception list is json5: the WHY lives beside the entry', () => {
    const { root } = tmpTarget(CLEAN);

    // An exception is a last resort, so the reason it exists has to travel with
    // it: strict JSON left every rationale in some worksheet the file never sees.
    jetpack.write(path.join(root, EXCEPTIONS_FILE), [
      '{',
      '  // The tag cloud links a slug the taxonomy page is not emitted at.',
      '  "blog/tags.html": [\'/blog/tags/a-and-r\'],',
      '}',
    ].join('\n'));

    assert.deepStrictEqual(loadLinkExceptions(root), { 'blog/tags.html': ['/blog/tags/a-and-r'] });
  });

  test('`omega test` surfaces a dead link and an out-of-date exception as smoke-check failures, and a deploy reads the two apart', () => {
    const { root, out } = tmpTarget({ ...CLEAN, 'index.html': page('/', '/about', '/spotify') });
    const read = { distDir: out, targetRoot: root };
    const dead = 'dead internal link: /spotify (linked from index.html); add the page or the file, or fix the link';
    const stale = `stale link exception in ${EXCEPTIONS_FILE}: index.html → /about resolves now; drop it`;

    jetpack.write(path.join(root, EXCEPTIONS_FILE), { 'index.html': ['/about'] });
    assert.deepStrictEqual(linkFindings(read), { dead: [dead], stale: [stale] });
    assert.deepStrictEqual(linkCheckFailures(read), [dead, stale]);

    jetpack.write(path.join(root, EXCEPTIONS_FILE), { 'index.html': ['/spotify'] });
    assert.deepStrictEqual(linkCheckFailures(read), []);
  });

  test('the check is unaffected by where the OS puts a temp dir', () => {
    // A guard on the walk's path handling: dist-relative ids, never absolute ones
    // (macOS hands out /var → /private/var symlinks, Windows hands out `\`).
    const { out } = tmpTarget({ ...CLEAN, 'deep/nested/page.html': page('/spotify') });

    assert.deepStrictEqual(checkDistLinks({ distDir: out }).offenders, ['/spotify (linked from deep/nested/page.html)']);
    assert.ok(!out.startsWith(path.join(os.tmpdir(), 'dist')), 'the fixture really is a temp target root');
  });

  test('a MOUNTED build resolves its own base path, not a site of dead links', () => {
    // A project site (brand.url carrying a path) ships every root-relative URL
    // under the mount point, while dist paths stay site-relative. Read raw, every
    // internal link on every page resolves against the wrong file and reads dead.
    const { out } = tmpTarget({
      'index.html': mount(page('/repo/', '/repo/about', '/repo/blog', 'https://example.com')),
      'about.html': mount(`<html><head><link href="/repo/assets/css/site.css"></head><body>${page('/repo/')}</body></html>`),
      'blog/index.html': mount(page('/repo/about/', './index')),
      'assets/css/site.css': 'body{}',
      // The mount changes nothing about a link that really is dead, and it is
      // named by the SITE url, the one a brand's exception list is written in.
      'gaps.html': mount(page('/repo/spotify')),
    });

    const result = checkDistLinks({ distDir: out });

    assert.deepStrictEqual(result.offenders, ['/spotify (linked from gaps.html)']);
    assert.deepStrictEqual(result.stale, []);
    assert.strictEqual(result.pageCount, 4, 'every html page was read: an empty walk would pass vacuously');
  });

  // ─── Pictures ────────────────────────────────────────────────────────────────
  test('a late picture with no file is named with its page', () => {
    assert.deepStrictEqual(offendersOf({ 'index.html': body(late('@src /assets/images/gone.jpg')) }), [
      '/assets/images/gone.jpg (linked from index.html)',
    ]);
  });

  test('a missing picture is named in a srcset, a late srcset, a late background and a poster', () => {
    const offenders = offendersOf({
      'index.html': body(
        '<img srcset="/assets/images/there.jpg 1x, /assets/images/gone-srcset.jpg 2x" alt="">',
        late('@srcset /assets/images/there.jpg 1x, /assets/images/gone-late.jpg 2x'),
        '<div data-lazy="@bg /assets/images/gone-background.jpg"></div>',
        '<video poster="/assets/images/gone-poster.jpg"></video>',
      ),
      'assets/images/there.jpg': 'pixels',
    });

    assert.deepStrictEqual(offenders, [
      '/assets/images/gone-background.jpg (linked from index.html)',
      '/assets/images/gone-late.jpg (linked from index.html)',
      '/assets/images/gone-poster.jpg (linked from index.html)',
      '/assets/images/gone-srcset.jpg (linked from index.html)',
    ]);
  });

  test("a picture of omega's own tag with no file is one line, by its own address", () => {
    assert.deepStrictEqual(offendersOf({ 'index.html': body(COVER) }), ['/assets/images/cover.png (linked from index.html)']);
  });

  test('that picture with all its sizes is named nowhere', () => {
    assert.deepStrictEqual(offendersOf({ 'index.html': body(COVER), ...COVER_FILES }), []);
  });

  test('that picture lacking one size is named by that size, since a browser that picks it falls back to no other', () => {
    const { 'assets/images/cover-640px.webp': lacking, ...others } = COVER_FILES;

    assert.deepStrictEqual(offendersOf({ 'index.html': body(COVER), ...others }), ['/assets/images/cover-640px.webp (linked from index.html)']);
  });

  test('one exception excuses a missing picture, sizes and all, and is out of date once its files are there', () => {
    const exceptions = { 'index.html': ['/assets/images/cover.png'] };
    const read = (dist) => {
      const { offenders, stale } = checkDistLinks({ distDir: tmpTarget(dist).out, exceptions });
      return { offenders, stale };
    };

    assert.deepStrictEqual(read({ 'index.html': body(COVER) }), { offenders: [], stale: [] });
    assert.deepStrictEqual(read({ 'index.html': body(COVER), ...COVER_FILES }), { offenders: [], stale: ['index.html → /assets/images/cover.png'] });
  });

  test('an exception for a picture on one page leaves it named on the other', () => {
    const dist = { 'index.html': body(COVER), 'about.html': body(COVER) };

    assert.deepStrictEqual(offendersOf(dist, { 'index.html': ['/assets/images/cover.png'] }), ['/assets/images/cover.png (linked from about.html)']);
  });

  test('a picture is found by its real name, whatever code its address writes for it', () => {
    const names = [
      ['our team.jpg', 'our%20team.jpg'],
      ['café.jpg', 'caf%C3%A9.jpg'],
      // A % that begins no code is a character of the name
      ['100%.jpg', '100%.jpg'],
      // Windows allows no | in a file name
      ...(process.platform === 'win32' ? [] : [['before|after.jpg', 'before%7Cafter.jpg']]),
    ];

    assert.deepStrictEqual(offendersOf({
      'index.html': body(...names.map(([, address]) => `<img src="/assets/images/${address}" alt="">`)),
      ...Object.fromEntries(names.map(([file]) => [`assets/images/${file}`, 'pixels'])),
    }), []);
  });

  test('a page that writes an & as &amp;, as a translated page does, has its picture and its link found', () => {
    assert.deepStrictEqual(offendersOf({
      'index.html': body('<a href="/r&amp;d">x</a>', late('@src /assets/images/R&amp;D%20team.jpg')),
      'r&d.html': body(),
      'assets/images/R&D team.jpg': 'pixels',
    }), []);
  });

  test("an address whose capitals are not the file's is named, on a disk that reads the two as one too", () => {
    assert.deepStrictEqual(offendersOf({
      'index.html': body('<a href="/About">x</a>', late('@src /assets/images/Photo.jpg')),
      'about.html': body(),
      'assets/images/photo.jpg': 'pixels',
    }), [
      '/About (linked from index.html)',
      '/assets/images/Photo.jpg (linked from index.html)',
    ]);
  });

  test("a picture's tag inside a script is code, and the script's own file is still checked", () => {
    assert.deepStrictEqual(offendersOf({
      'index.html': body('<script>document.body.innerHTML = \'<img src="/made/\' + id + \'.jpg" alt="">\';</script>', '<script src="/assets/js/gone.js"></script>'),
    }), ['/assets/js/gone.js (linked from index.html)']);
  });

  test('a picture on another site, a data: one, an empty address and a late class are left alone', () => {
    assert.deepStrictEqual(offendersOf({
      'index.html': body(
        late('@src https://cdn.example.com/a.jpg'),
        late('@srcset https://cdn.example.com/a.jpg 1x, //cdn.example.com/b.jpg 2x'),
        late(`@src ${BLANK}`),
        `<img srcset="${BLANK} 1x" alt="">`,
        late('@src '),
        '<img src="" srcset="" alt="">',
        '<video poster=""></video>',
        late('@class arrived'),
      ),
    }), []);
  });

  // What a build under a base path writes is test/images/built-tags.test.js's; a browser asks for an address without it at the wrong place.
  test('on a site served under a base path, an address without it is named though its file is there', () => {
    assert.deepStrictEqual(offendersOf({
      'index.html': mount(body('<a href="/repo/about">x</a><a href="/about">x</a>', late('@src /repo/assets/images/there.jpg'), late('@src /assets/images/there.jpg'))),
      'about.html': mount(body()),
      'assets/images/there.jpg': 'pixels',
    }), [
      '/about (linked from index.html)',
      '/assets/images/there.jpg (linked from index.html)',
    ]);
  });

  test('a tag shown as code, in a sentence or in a block, is text: its addresses are not read', () => {
    assert.deepStrictEqual(offendersOf({
      'index.html': body(
        '<p>Write <code>&lt;img src="/logo.png"&gt;</code> where the logo goes.</p>',
        '<pre><code>&lt;a href="/nowhere"&gt;Nowhere&lt;/a&gt;</code></pre>',
        '<a href="/gone">x</a>',
      ),
    }), ['/gone (linked from index.html)']);
  });

  test('the text of a script in an attribute hides no dead link after it', () => {
    assert.deepStrictEqual(offendersOf({
      'index.html': body(
        '<button data-copy=\'<script src="https://cdn.example.com/widget.js">\'>Copy</button>',
        '<a href="/gone">x</a>',
        '<script>start();</script>',
      ),
    }), ['/gone (linked from index.html)']);
  });

  test('two missing files of one name with two endings, both excused, are both still in date', () => {
    const { out } = tmpTarget({ 'index.html': body(late('@src /assets/images/cover.jpg'), late('@src /assets/images/cover.png')) });
    const { offenders, stale } = checkDistLinks({ distDir: out, exceptions: { 'index.html': ['/assets/images/cover.jpg', '/assets/images/cover.png'] } });

    assert.deepStrictEqual({ offenders, stale }, { offenders: [], stale: [] });
  });
});
