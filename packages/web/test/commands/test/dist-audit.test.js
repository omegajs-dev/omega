/**
 * The built-output audit checks:
 * the four cheap questions `omega test` asks of a real `dist/` beside the link
 * check — page
 * meta, anchor fragments, image `alt`, and sitemap orphans.
 *
 * Same doctrine as the link check, so the dist trees here are written to disk
 * for real: every check resolves something against the files a build wrote, and
 * a mocked filesystem would prove nothing about the contract it enforces.
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/web/test');
const jetpack = require('fs-jetpack');

const { auditDist, FRAMEWORK_HASH_ROUTES } = require('../../../dist/dist-audit.js');
const { loadExceptions, loadLinkExceptions, EXCEPTIONS_FILE } = require('../../../dist/link-resolver.js');
const { auditCheckFailures, linkCheckFailures } = require('../../../dist/test/smoke.js');
const { CORE_DIR } = require('../../lib/web-target.js');

/** A target root with a `dist/` written from `{ relativePath: contents }`. */
function tmpTarget(dist) {
  const root = mkTmp('omega-audit-');
  const out = path.join(root, 'dist');
  for (const [file, contents] of Object.entries(dist)) {
    jetpack.write(path.join(out, file), contents);
  }
  return { root, out };
}

/** A page the way the theme's head renders one: titled, described, indexable. */
const page = (title, body = '') => '<html><head>'
  + `<title>${title}</title>`
  + `<meta name="description" content="A page about ${title}."/>`
  + '<meta name="robots" content="index"/>'
  + `</head><body>${body}</body></html>`;

/** The sitemap the same build emits, from the URLs it lists. */
const sitemap = (...urls) => `<?xml version="1.0" encoding="UTF-8"?><urlset>${
  urls.map((url) => `<url><loc>https://example.com${url === '/' ? '' : url}</loc></url>`).join('')
}</urlset>`;

/** The shape a healthy build has: every check passes with ZERO exceptions. */
const CLEAN = {
  'index.html': page('Home', '<a href="/about#team">the team</a><img src="/assets/hero.png" alt="A hero"/>'),
  'about.html': page('About', '<h2 id="team">Team</h2><a href="#team">jump</a><img src="/assets/team.png" alt=""/>'),
  'sitemap.xml': sitemap('/', '/about'),
};

describe('dist-audit', () => {
  // ---- (a) meta title and description
  test('a built page with no meta title or description fails the meta check', () => {
    const { out } = tmpTarget({
      ...CLEAN,
      'bare.html': '<html><head></head><body>no head at all</body></html>',
      'sitemap.xml': sitemap('/', '/about', '/bare'),
    });

    const audit = auditDist({ distDir: out });

    assert.deepStrictEqual(audit.meta.offenders, ['bare.html → description', 'bare.html → title']);
    assert.deepStrictEqual(audit.meta.stale, []);
  });

  test('a title or description rendered EMPTY is a missing one', () => {
    // The head always emits both tags, so presence proves nothing: a page whose
    // `meta.description` resolved to nothing ships `content=""` and reads as
    // described to any scan that only counts tags.
    const { out } = tmpTarget({
      ...CLEAN,
      'blank.html': '<html><head><title>  </title><meta name="description" content=""/></head><body>x</body></html>',
      'sitemap.xml': sitemap('/', '/about', '/blank'),
    });

    assert.deepStrictEqual(auditDist({ distDir: out }).meta.offenders, [
      'blank.html → description',
      'blank.html → title',
    ]);
  });

  test('a raw `>` inside a quoted `content` does not end the meta tag', () => {
    // The production minifier decodes `&lt;`/`&gt;` inside attribute values, so a
    // description that mentions `<11th Floor>` ships the brackets raw.
    const { out } = tmpTarget({
      ...CLEAN,
      'tower.html': '<html><head><title>Orbis Tower</title>'
        + '<meta name="description" content="Orbis Tower <11th Floor> is a map."/></head><body>x</body></html>',
      'sitemap.xml': sitemap('/', '/about', '/tower'),
    });

    assert.deepStrictEqual(auditDist({ distDir: out }).meta.offenders, []);
  });

  test('a healthy build passes every check with ZERO exceptions', () => {
    const audit = auditDist({ distDir: tmpTarget(CLEAN).out });

    for (const check of ['meta', 'fragments', 'alt', 'sitemap']) {
      assert.deepStrictEqual(audit[check].offenders, [], `${check}: a healthy build needs no exception list`);
      assert.deepStrictEqual(audit[check].stale, [], `${check}: nothing declared, nothing stale`);
    }
    assert.strictEqual(audit.pageCount, 2, 'every html page was read: an empty walk would pass vacuously');
  });

  // ---- (b) anchor fragments
  test('an anchor fragment that matches no id on the linked page fails', () => {
    const { out } = tmpTarget({
      ...CLEAN,
      'index.html': page('Home', '<a href="/about#pricing">pricing</a><a href="#nowhere">self</a>'),
    });

    assert.deepStrictEqual(auditDist({ distDir: out }).fragments.offenders, [
      'about.html → #pricing (linked from index.html)',
      'index.html → #nowhere (linked from index.html)',
    ]);
  });

  test('a link that writes an & as &amp; is read as the page it names, so its missing part is found', () => {
    const { out } = tmpTarget({
      ...CLEAN,
      'index.html': page('Home', '<a href="/r&amp;d#team">the team</a><a href="/r&amp;d#pricing">pricing</a>'),
      'r&d.html': page('Research', '<h2 id="team">Team</h2>'),
    });

    assert.deepStrictEqual(auditDist({ distDir: out }).fragments.offenders, ['r&d.html → #pricing (linked from index.html)']);
  });

  test("a fragment on a page the build never wrote is the LINK check's business", () => {
    // One failure per break: `/gone` is a dead link, and reporting it twice would
    // make fixing one link look like fixing two things.
    const { out } = tmpTarget({ ...CLEAN, 'index.html': page('Home', '<a href="/gone#anywhere">gone</a>') });

    assert.deepStrictEqual(auditDist({ distDir: out }).fragments.offenders, []);
  });

  test("a fragment that leaves the site is not this check's business", () => {
    const { out } = tmpTarget({
      ...CLEAN,
      'index.html': page('Home', '<a href="https://example.com/x#y">out</a><a href="#">top</a><a href="/about#team">in</a>'),
    });

    assert.deepStrictEqual(auditDist({ distDir: out }).fragments.offenders, []);
  });

  test('the fragment exception is declared on the page that OWNS the anchor', () => {
    // Unlike a link exception (per SOURCE page), an anchor is a fact about the
    // page carrying it: a hash the target routes in JS is right on every page
    // that links it, and 190 nav pages must not each declare the same thing.
    const { root, out } = tmpTarget({
      ...CLEAN,
      'index.html': page('Home', '<a href="/about#pricing">pricing</a>'),
      'blog.html': page('Blog', '<a href="/about#pricing">pricing</a>'),
      'sitemap.xml': sitemap('/', '/about', '/blog'),
    });

    const excused = auditDist({ distDir: out, exceptions: { 'about.html': { fragments: ['#pricing'] } } });
    assert.deepStrictEqual(excused.fragments.offenders, []);
    assert.deepStrictEqual(excused.fragments.stale, []);

    // …and the declaration is itself checked: the id exists now, so the entry
    // stands over a fixed anchor and masks the next break at it.
    jetpack.write(path.join(out, 'about.html'), page('About', '<h2 id="team">Team</h2><h2 id="pricing">Pricing</h2>'));
    const fixed = auditDist({ distDir: out, exceptions: { 'about.html': { fragments: ['#pricing'] } } });
    assert.deepStrictEqual(fixed.fragments.stale, ['about.html → #pricing']);

    assert.deepStrictEqual(loadLinkExceptions(root), {}, 'a fragments-only entry declares no dead links');
  });

  test("the hashes @omega.js/web's OWN pages route in JS need no consumer exception", () => {
    // The account page maps `#billing` onto its `billing-section` element in JS,
    // and the nav links it from every page in the build: a framework-owned
    // pattern no brand can fix, so no brand declares it (the default pages are
    // clean with zero exceptions).
    const { out } = tmpTarget({
      ...CLEAN,
      'index.html': page('Home', '<a href="/dashboard/account#billing">billing</a>'),
      'dashboard/account.html': page('Account', '<div id="billing-section"></div>'),
    });

    const audit = auditDist({ distDir: out });
    assert.deepStrictEqual(audit.fragments.offenders, []);
    assert.deepStrictEqual(audit.fragments.stale, [], 'a framework route is never stale: a brand may drop the page');
  });

  test('a TRANSLATED copy of a framework page is the same page', () => {
    // The translation lane writes `es/contact.html`: the same document under a
    // language prefix, so what the framework routes in JS there is what it routes
    // in English (and a brand that has no English copy still needs no exception).
    const { out } = tmpTarget({
      ...CLEAN,
      'es/index.html': page('Inicio', '<a href="/es/contact#chat">chat</a>'),
      'es/contact.html': page('Contacto'),
      'sitemap.xml': sitemap('/', '/about', '/es', '/es/contact'),
    });

    assert.deepStrictEqual(auditDist({ distDir: out }).fragments.offenders, []);
  });

  test('the legal blueprint links the account page at /dashboard/account, on hashes it routes', () => {
    // `/account` is the redirect page; the account layout builds to
    // dashboard/account.html, whose hashes the page routes in JS. A target with no
    // legal or account page of its own builds both as-is, with zero exceptions.
    const legalDir = path.join(CORE_DIR, '_layouts', 'blueprint', 'legal');
    const routes = FRAMEWORK_HASH_ROUTES['dashboard/account.html'];

    const links = [];
    for (const file of ['privacy.md', 'terms.md']) {
      for (const match of jetpack.read(path.join(legalDir, file)).matchAll(/((?:\/[\w-]+)*)\/account#([\w-]+)/g)) {
        links.push({ file, prefix: match[1], fragment: match[2] });
      }
    }

    const fragments = [...new Set(links.map((link) => link.fragment))].sort();
    assert.deepStrictEqual(fragments, ['data-request', 'delete', 'refund'], 'the account fragments the blueprint links');
    assert.deepStrictEqual(links.filter((link) => link.prefix !== '/dashboard').map((link) => `${link.file} → ${link.prefix}/account#${link.fragment}`), [], 'links that miss /dashboard/account');
    assert.deepStrictEqual(fragments.filter((fragment) => !routes.includes(`#${fragment}`)), [], 'fragments the account page does not route');
  });

  // ---- (c) image alt
  test('an <img> with no alt attribute fails, and alt="" is a valid decorative image', () => {
    const { out } = tmpTarget({
      ...CLEAN,
      'gallery.html': page('Gallery', '<img src="/assets/a.png"/><img src="/assets/b.png" alt=""/><img alt="c" src="/assets/c.png"/>'),
      'sitemap.xml': sitemap('/', '/about', '/gallery'),
    });

    assert.deepStrictEqual(auditDist({ distDir: out }).alt.offenders, ['gallery.html → /assets/a.png']);
  });

  test('`alt` as the MINIFIER writes it (a valueless attribute) is an alt', () => {
    // minify-html collapses `alt=""` to a bare `alt`, which is the shape almost
    // every decorative image in a production build ships in: read as missing, the
    // check reports a wall of images that are already declared decorative.
    const { out } = tmpTarget({
      ...CLEAN,
      'lazy.html': page('Lazy', '<img data-lazy="@src /assets/a.jpg" src="/assets/blank.gif" alt>'
        + '<img data-alt="not an alt" src="/assets/b.jpg">'),
      'sitemap.xml': sitemap('/', '/about', '/lazy'),
    });

    assert.deepStrictEqual(auditDist({ distDir: out }).alt.offenders, ['lazy.html → /assets/b.jpg']);
  });

  test('a raw `>` inside a quoted attribute value does not end the img tag', () => {
    // The `alt` sits AFTER the bracket, so a scan that stops at the first `>`
    // never reaches it; the last image has none and is reported by its real src.
    const { out } = tmpTarget({
      ...CLEAN,
      'compare.html': page('Compare', '<img title="a > b" alt="A" src="/assets/a.png">'
        + "<img data-note='c > d' alt src=\"/assets/c.png\"><img title=\"e > f\" src=\"/assets/e.png\">"),
      'sitemap.xml': sitemap('/', '/about', '/compare'),
    });

    assert.deepStrictEqual(auditDist({ distDir: out }).alt.offenders, ['compare.html → /assets/e.png']);
  });

  test('an <img> DISPLAYED as escaped code is not an image the page emits', () => {
    // The same rule the link check keeps: a <pre> block prints source.
    const { out } = tmpTarget({
      ...CLEAN,
      'docs.html': page('Docs', '<pre><code>&lt;img src="/assets/x.png"&gt;</code></pre><img src="/assets/real.png"/>'),
      'sitemap.xml': sitemap('/', '/about', '/docs'),
    });

    assert.deepStrictEqual(auditDist({ distDir: out }).alt.offenders, ['docs.html → /assets/real.png']);
  });

  test('an alt exception excuses its own page only, and a fixed one is reported', () => {
    const { out } = tmpTarget({
      ...CLEAN,
      'a.html': page('A', '<img src="/assets/logo.png"/>'),
      'b.html': page('B', '<img src="/assets/logo.png"/>'),
      'sitemap.xml': sitemap('/', '/about', '/a', '/b'),
    });

    const declared = auditDist({ distDir: out, exceptions: { 'a.html': { alt: ['/assets/logo.png'] } } });
    assert.deepStrictEqual(declared.alt.offenders, ['b.html → /assets/logo.png']);
    assert.deepStrictEqual(declared.alt.stale, []);

    const stale = auditDist({ distDir: out, exceptions: { 'about.html': { alt: ['/assets/team.png'] } } });
    assert.deepStrictEqual(stale.alt.stale, ['about.html → /assets/team.png']);
  });

  // ---- (d) sitemap orphans
  test('an indexable built page missing from sitemap.xml is an orphan', () => {
    const { out } = tmpTarget({ ...CLEAN, 'pricing.html': page('Pricing') });

    assert.deepStrictEqual(auditDist({ distDir: out }).sitemap.offenders, ['pricing.html → /pricing']);
  });

  test("the orphan check reads the ONE flag off the build, and keeps no URL list", () => {
    // Noindex and sitemap membership are ONE decision, and every automatic
    // exclusion lives in the engine, so the dev surface, /admin/, drafts
    // and redirect stubs all reach this check as the same rendered `noindex`.
    // The check has no families of its own to know about.
    const noindex = (title) => `<html><head><title>${title}</title>`
      + '<meta name="description" content="x"/>'
      + '<meta name="robots" content="noindex"/></head><body>x</body></html>';

    const { out } = tmpTarget({
      ...CLEAN,
      'account.html': noindex('Account'),
      'test/styleguide.html': noindex('Styleguide'),
      'admin/users.html': noindex('Users'),
    });

    assert.deepStrictEqual(auditDist({ distDir: out }).sitemap.offenders, []);

    // And an INDEXABLE page the sitemap forgot is still the finding this check exists for.
    const { out: leaky } = tmpTarget({ ...CLEAN, 'admin/users.html': page('Users') });
    assert.deepStrictEqual(auditDist({ distDir: leaky }).sitemap.offenders, ['admin/users.html → /admin/users']);
  });

  test("the pages a build COPIES from a vendor are not the brand's pages", () => {
    // Firebase's self-hosted OAuth helpers land in dist verbatim (titleless,
    // description-less, never in the sitemap) and no brand may edit them, so
    // reporting them would be a permanent failure with no fix on either side.
    const { out } = tmpTarget({
      ...CLEAN,
      '__/auth/handler.html': '<html><head></head><body><img src="/x.png"></body></html>',
      '__/auth/iframe.html': '<html><head></head><body></body></html>',
    });

    const audit = auditDist({ distDir: out });
    for (const check of ['meta', 'alt', 'sitemap']) {
      assert.deepStrictEqual(audit[check].offenders, [], `${check}: vendor markup is not audited`);
    }
    assert.strictEqual(audit.pageCount, 2, 'and it is not counted as a page of the site');
  });

  test('a build with no sitemap.xml turns the orphan check off, not loud', () => {
    // A brand can suppress the default page; nothing to compare against is not a
    // wall of orphans.
    const { 'sitemap.xml': dropped, ...noSitemap } = CLEAN;
    const audit = auditDist({ distDir: tmpTarget(noSitemap).out });

    assert.ok(dropped, 'the clean fixture really did ship a sitemap');
    assert.deepStrictEqual(audit.sitemap.offenders, []);
    assert.strictEqual(audit.pageCount, 2, 'the other three checks still ran');
  });

  test('a whole-check exception is `true`, and it fails once the page is listed', () => {
    const { out } = tmpTarget({ ...CLEAN, 'pricing.html': page('Pricing') });

    const excused = auditDist({ distDir: out, exceptions: { 'pricing.html': { sitemap: true } } });
    assert.deepStrictEqual(excused.sitemap.offenders, []);
    assert.deepStrictEqual(excused.sitemap.stale, []);

    const listed = auditDist({
      distDir: tmpTarget({ ...CLEAN, 'pricing.html': page('Pricing'), 'sitemap.xml': sitemap('/', '/about', '/pricing') }).out,
      exceptions: { 'pricing.html': { sitemap: true } },
    });
    assert.deepStrictEqual(listed.sitemap.stale, ['pricing.html'], 'the page is in the sitemap now: drop the entry');
  });

  test('a MOUNTED build reads its own base path, not a site of orphans', () => {
    // A project site (brand.url carrying a path) ships every root-relative URL
    // under the mount point, and the sitemap's absolute locs carry it too, while
    // dist paths stay site-relative. Read raw, every page reads as an orphan and
    // every fragment target goes missing.
    const mount = (html) => html.replace('<html>', '<html data-omega-path-prefix="/repo">');
    const { out } = tmpTarget({
      'index.html': mount(page('Home', '<a href="/repo/about#team">the team</a>')),
      'about.html': mount(page('About', '<h2 id="team">Team</h2>')),
      'sitemap.xml': '<?xml version="1.0" encoding="UTF-8"?><urlset>'
        + '<url><loc>https://example.com/repo</loc></url><url><loc>https://example.com/repo/about</loc></url>'
        + '</urlset>',
    });

    const audit = auditDist({ distDir: out });
    assert.deepStrictEqual(audit.sitemap.offenders, []);
    assert.deepStrictEqual(audit.fragments.offenders, []);
  });

  // ---- The exception file, and the smoke-check lines
  test('the exception file carries one list per check, and a bare array is the link list', () => {
    const { root } = tmpTarget(CLEAN);

    jetpack.write(path.join(root, EXCEPTIONS_FILE), [
      '{',
      "  // The short shape: an array is the link check's list.",
      "  \"blog/tags.html\": ['/blog/tags/a-and-r'],",
      '  "legal/eula.html": {',
      '    // One list per check, on the page that owns the finding.',
      "    meta: ['description'],",
      "    alt: ['/assets/images/seal.png'],",
      '    sitemap: true,',
      '  },',
      '}',
    ].join('\n'));

    assert.deepStrictEqual(loadExceptions(root), {
      'blog/tags.html': { links: ['/blog/tags/a-and-r'] },
      'legal/eula.html': { meta: ['description'], alt: ['/assets/images/seal.png'], sitemap: true },
    });
    assert.deepStrictEqual(loadLinkExceptions(root), { 'blog/tags.html': ['/blog/tags/a-and-r'] });

    // A check nobody runs is a typo, and a typo that reads as "no exception"
    // turns the declaration off silently.
    jetpack.write(path.join(root, EXCEPTIONS_FILE), { 'legal/eula.html': { images: ['/assets/x.png'] } });
    assert.throws(() => loadExceptions(root), { message: /images/ });
  });

  test('`true` for a page\'s links excuses every one of them, and its other faults and another page\'s dead link are still reported', () => {
    const { root, out } = tmpTarget({
      'index.html': page('Home', '<a href="/faulty">faulty</a><a href="/gone">gone</a>'),
      'faulty.html': '<html><head></head><body><a href="/gone">gone</a><a href="/lost">lost</a><a href="#nowhere">self</a><img src="/assets/seal.png"/></body></html>',
      'assets/seal.png': 'pixels',
      'sitemap.xml': sitemap('/'),
    });
    const read = { distDir: out, targetRoot: root };
    jetpack.write(path.join(root, EXCEPTIONS_FILE), { 'faulty.html': { links: true } });

    assert.deepStrictEqual(linkCheckFailures(read), [
      'dead internal link: /gone (linked from index.html); add the page or the file, or fix the link',
    ]);
    assert.deepStrictEqual(auditCheckFailures(read).map((line) => line.split(':')[0]), [
      'missing page meta',
      'missing page meta',
      'dead anchor fragment',
      'image without alt',
      'page missing from sitemap.xml',
    ]);
  });

  test('a typo in the exception file fails `omega test`, naming the file and the reason', () => {
    const { root, out } = tmpTarget(CLEAN);
    jetpack.write(path.join(root, EXCEPTIONS_FILE), "{ 'index.html': ['/x' }\n");

    assert.throws(() => auditCheckFailures({ distDir: out, targetRoot: root }), {
      message: "config/link-exceptions.json5 cannot be read: JSON5: invalid character '}' at 1:23",
    });
  });

  test('`omega test` surfaces all four checks as smoke-check failures', () => {
    const { root, out } = tmpTarget({
      ...CLEAN,
      'index.html': page('Home', '<a href="/about#pricing">pricing</a><img src="/assets/hero.png"/>'),
      'bare.html': '<html><head></head><body>x</body></html>',
    });

    assert.deepStrictEqual(auditCheckFailures({ distDir: out, targetRoot: root }), [
      "missing page meta: bare.html → description; set it in the page's meta: frontmatter",
      "missing page meta: bare.html → title; set it in the page's meta: frontmatter",
      'dead anchor fragment: about.html → #pricing (linked from index.html); add the id to the page or fix the link',
      'image without alt: index.html → /assets/hero.png; add alt (alt="" for a decorative image)',
      "page missing from sitemap.xml: bare.html → /bare; a page kept out of the sitemap must also be noindex (meta.index: false, one decision for both), or declare 'sitemap: true' for it in config/link-exceptions.json5",
    ]);

    // Declared, and every declaration is itself checked.
    jetpack.write(path.join(root, EXCEPTIONS_FILE), {
      'bare.html': { meta: ['title', 'description'], sitemap: true },
      'about.html': { fragments: ['#pricing'] },
      'index.html': { alt: ['/assets/hero.png', '/assets/gone.png'] },
    });
    assert.deepStrictEqual(auditCheckFailures({ distDir: out, targetRoot: root }), [
      `stale alt exception in ${EXCEPTIONS_FILE}: index.html → /assets/gone.png passes now; drop it`,
    ]);
  });
});
