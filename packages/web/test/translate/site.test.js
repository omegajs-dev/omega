/**
 * translateSite integration — a handcrafted dist/ (no Eleventy needed) run
 * through the real pipeline with a fake provider: /{lang}/ copies, localized
 * chrome (lang/dir/canonical/og), link rewriting, exclusions (system + config
 * + socials + opt-out attr), hreflang stitching into originals, the committed
 * per-string cache (hits, human overrides), the only-filter, and per-page
 * failure fallback. The one built page is /careers, whose layout chain is the
 * thing its case is about.
 */
const fs = require('node:fs');
const path = require('node:path');
const { stripVTControlCharacters } = require('node:util');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, captureConsole, escapeRegex, stubModule } = require('@omega.js/web/test');
const { CI_FLAGS } = require('../../dist/vendor/devkit/ci.js');
const { webTarget } = require('../lib/web-target.js');
const { buildWith, miniData } = require('../lib/build.js');

const { translateSite } = require('../../dist/translate/index.js');
const translateCommand = require('../../dist/commands/translate.js');
const { scaffoldDefaults } = require('../../dist/scaffold.js');
const { hashKey, CONTROL } = require('../../dist/vendor/devkit/translate/index.js');

// This file is about the PROVIDER pass. The framework's own default pages ride a
// second, PACKAGED cache that would put copies under /es/signin here, so every run
// points at a packaged root that does not exist. packaged-defaults.test.js owns
// that lane.
const NO_PACKAGED = path.join(mkTmp('omega-packaged-'), 'absent');
// A runner makes every pass cache-only, so a case that expects live calls reads an env with no CI flag.
const translate = (options) => translateSite({ packagedRoot: NO_PACKAGED, env: ownEnv(CI_FLAGS), ...options });

const PAGE = (title, body, prefix = '') => `<!doctype html><html lang="en" dir="ltr"${prefix ? ` data-omega-path-prefix="${prefix}"` : ''}><head>
<title>${title}</title>
<meta name="description" content="A fine page"/>
<meta name="robots" content="index"/>
<meta property="og:url" content="https://mini.co/"/>
<meta property="og:locale" content="en"/>
<link rel="canonical" href="https://mini.co/"/>
<link rel="alternate" href="https://mini.co/" hreflang="x-default"/>
<link rel="alternate" href="https://mini.co/" hreflang="en"/>
</head><body>${body}</body></html>`;

// The built sitemap as defaults/pages/sitemap.html emits it (source language
// only, entries in loc byte order, the home loc bare)
const SITEMAP_ENTRY = (loc, priority) => `  <url>
    <loc>${loc}</loc>
    <lastmod>2026-07-29T00:00:00.000Z</lastmod>
    <changefreq>weekly</changefreq>
    <priority>${priority}</priority>
  </url>`;

const SITEMAP = (base = 'https://mini.co') => `<?xml version="1.0" encoding="UTF-8"?>
<urlset
  xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
  xmlns:xhtml="http://www.w3.org/1999/xhtml"
  >
${[
    SITEMAP_ENTRY(base, '1.0'),
    SITEMAP_ENTRY(`${base}/about`, '0.5'),
    SITEMAP_ENTRY(`${base}/signin`, '0.5'),
  ].join('\n')}
</urlset>
`;

/**
 * Stage a consumer root with a built dist. `prefix` stages what a MOUNTED
 * build emits: the base path stamped on <html>, every internal href
 * already carrying it, and the sitemap written from a `brand.url` that carries
 * it too (absolute URLs are built from brand.url — README: nothing prefixes
 * them twice). dist itself is the mount root, so file paths never carry it.
 */
function stage(prefix = '', root = mkTmp('omega-wtr-')) {
  const dist = path.join(root, 'dist');

  const write = (rel, html) => {
    const file = path.join(dist, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, html);
  };

  write('index.html', PAGE('Welcome home', `
    <p>Grow faster with MiniCo</p>
    <a href="${prefix}/about">About us</a>
    <a href="${prefix}/signin">Sign in</a>
    <a href="https://external.example/x">External</a>
    <span data-omega-no-translate>Do Not Touch</span>
    <input type="submit" value="Send it"/>
    <input type="hidden" value="csrf-token-123"/>`, prefix));
  write('about/index.html', PAGE('About - MiniCo', '<p>The consumer about page</p>', prefix));
  write('signin/index.html', PAGE('Sign in', '<p>Email address</p>', prefix));
  write('admin/panel/index.html', PAGE('Admin', '<p>Secret admin copy</p>', prefix));
  write('skipme/index.html', PAGE('Skipped', '<p>User-excluded page</p>', prefix));
  write('twitter.html', PAGE('Social redirect', '<p>Social</p>', prefix));
  write('sitemap.xml', SITEMAP(`https://mini.co${prefix}`));

  return { root, dist };
}

const CONFIG = {
  brand: { name: 'MiniCo', url: 'https://mini.co' },
  socials: { twitter: 'minico' },
  // `include` is the route list: the default ['**', '!blog/**'] plus one
  // brand page kept out by hand.
  translation: { languages: ['es', 'ar'], include: ['**', '!blog/**', '!skipme'] },
};

// The same brand served as a project site under /workkit: brand.url carries
// the mount point, exactly as the base-path contract describes it.
const MOUNTED_CONFIG = { ...CONFIG, brand: { ...CONFIG.brand, url: 'https://mini.co/workkit' } };

/** Fake provider: suffixes each string with ·<lang>, tracks calls per lang. */
function fakeSend(calls) {
  return async ({ user }) => {
    const lang = user.match(/^Target language: (\S+)/)[1];
    calls.push(lang);
    const payload = JSON.parse(user.slice(user.indexOf('\n\n') + 2));
    return { text: JSON.stringify(payload.map((s) => (s === CONTROL ? s : `${s.trim()}·${lang}`))), usage: { input: 1, output: 1 } };
  };
}

/**
 * Every language-prefixed internal link in every copy under dist/<lang>
 * resolves to a file: a produced copy links its siblings at /<lang>/…,
 * so a pair with no file there ships a dead link. /es → es.html (the language
 * home is a file), /es/about → es/about/index.html.
 */
function danglingLanguageLinks(dist, langs) {
  const copies = langs.flatMap((lang) => [
    `${lang}.html`,
    ...(fs.existsSync(path.join(dist, lang)) ? fs.readdirSync(path.join(dist, lang), { recursive: true }).map((rel) => path.join(lang, rel)) : []),
  ]).filter((rel) => rel.endsWith('.html') && fs.existsSync(path.join(dist, rel)));

  return copies.flatMap((rel) => [...fs.readFileSync(path.join(dist, rel), 'utf8').matchAll(/href="\/([a-z]{2})(\/[^"#?]*)?"/g)]
    .filter(([, lang]) => langs.includes(lang))
    .map(([href, lang, sub]) => ({ from: rel, href, file: sub ? path.join(lang, sub, 'index.html') : `${lang}.html` }))
    .filter(({ file }) => !fs.existsSync(path.join(dist, file))));
}

/**
 * The language chrome a page advertises, every occurrence kept so a duplicate
 * shows: its hreflang codes and its og:locale:alternate locales, each sorted.
 */
function alternatesOf(dist, rel) {
  const html = fs.readFileSync(path.join(dist, rel), 'utf8');
  const hreflang = [...html.matchAll(/<link\b[^>]*\bhreflang="([^"]+)"[^>]*>/g)].map((m) => m[1]).sort();
  const locales = [...html.matchAll(/<meta\b[^>]*property="og:locale:alternate"[^>]*>/g)]
    .map(([tag]) => tag.match(/content="([^"]*)"/)[1])
    .sort();
  return { hreflang, locales };
}

describe('translate', () => {
  test('translateSite: copies, chrome, links, exclusions, alternates, cache', async () => {
    const { root, dist } = stage();
    const calls = [];

    const stats = await translate({ root, outDir: dist, config: CONFIG, send: fakeSend(calls) });

    // Copies exist for translatable pages only. The language HOME lands as
    // <lang>.html (a FILE, matching the extensionless canonical /es); an
    // es/index.html would force Pages' directory redirect (/es → /es/) into
    // a 301 loop with the zone's strip-trailing-slash rule.
    assert.ok(fs.existsSync(path.join(dist, 'es.html')));
    assert.ok(!fs.existsSync(path.join(dist, 'es', 'index.html')), 'language home is a file, not a directory index');
    assert.ok(fs.existsSync(path.join(dist, 'es', 'about', 'index.html')));
    assert.ok(fs.existsSync(path.join(dist, 'ar.html')));
    assert.ok(!fs.existsSync(path.join(dist, 'es', 'signin')), 'framework default page excluded from the provider pass');
    assert.ok(!fs.existsSync(path.join(dist, 'es', 'admin')), 'system folder excluded');
    assert.ok(!fs.existsSync(path.join(dist, 'es', 'skipme')), 'the include list\'s negation honored');
    assert.ok(!fs.existsSync(path.join(dist, 'es', 'twitter.html')), 'socials redirect excluded');
    assert.strictEqual(stats.pages, 2);

    const es = fs.readFileSync(path.join(dist, 'es.html'), 'utf8');

    // Text + title + meta translated; opt-out and hidden input untouched
    assert.ok(es.includes('Welcome home·es'), 'title translated');
    assert.ok(es.includes('Grow faster with MiniCo·es'), 'body text translated');
    assert.ok(es.includes('A fine page·es'), 'meta description translated');
    assert.ok(es.includes('Send it·es'), 'submit value translated');
    assert.ok(es.includes('Do Not Touch'), 'data-omega-no-translate kept');
    assert.ok(!es.includes('Do Not Touch·es'), 'opt-out really skipped');
    assert.ok(es.includes('csrf-token-123'), 'hidden input value untouched');
    assert.ok(!es.includes('csrf-token-123·es'), 'hidden input value never translated');

    // Localized chrome
    assert.ok(es.includes('lang="es"'));
    assert.ok(es.includes('dir="ltr"'));
    assert.ok(es.includes('<link rel="canonical" href="https://mini.co/es"'));
    assert.ok(es.includes('content="https://mini.co/es"'), 'og:url localized');
    assert.ok(es.includes('property="og:locale" content="es_ES"'), 'og:locale in Open Graph language_TERRITORY form');
    assert.ok(es.includes('og:locale:alternate" content="en_US"'));
    assert.ok(es.includes('og:locale:alternate" content="ar_AR"'));
    assert.ok(!es.includes('og:locale:alternate" content="es"'), 'no bare-code locale alternates');

    // Links: internal rewritten, excluded + external untouched
    assert.ok(es.includes('href="/es/about"'));
    assert.ok(es.includes('href="/signin"'), 'excluded route link not rewritten');
    assert.ok(es.includes('https://external.example/x'));

    // RTL
    const ar = fs.readFileSync(path.join(dist, 'ar.html'), 'utf8');
    assert.ok(ar.includes('lang="ar"') && ar.includes('dir="rtl"'));

    // Originals gained hreflang alternates for exactly the produced languages
    const original = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
    assert.ok(original.includes('hreflang="es"'));
    assert.ok(original.includes('hreflang="ar"'));
    assert.ok(original.includes('https://mini.co/es'), 'alternate href points at the copy');

    // Committed cache exists and is a hash → string map
    const cacheFile = path.join(root, 'translations', 'es', 'pages', 'home.json');
    assert.ok(fs.existsSync(cacheFile));
    const cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    assert.strictEqual(cache[hashKey('Welcome home')], 'Welcome home·es');

    // Second run: fully cached, the provider must never be called
    const rerun = await translate({
      root, outDir: dist, config: CONFIG,
      send: async () => { throw new Error('provider must not be called on a warm cache'); },
    });
    assert.strictEqual(rerun.newStrings, 0);
    assert.ok(rerun.cachedStrings > 0);
    assert.deepStrictEqual(rerun.failures, []);

    // Human override: hand-edit a cached value → it wins on rebuild
    cache[hashKey('Welcome home')] = 'Bienvenido a casa';
    fs.writeFileSync(cacheFile, JSON.stringify(cache));
    await translate({ root, outDir: dist, config: CONFIG, send: async () => { throw new Error('no calls'); } });
    const esAgain = fs.readFileSync(path.join(dist, 'es.html'), 'utf8');
    assert.ok(esAgain.includes('Bienvenido a casa'), 'hand-edited cache value sticks');
  });

  test('the framework keeps its own default pages off the provider with no config exclude at all', async () => {
    const root = mkTmp('omega-wtr-');
    const dist = path.join(root, 'dist');
    const write = (rel, html) => {
      fs.mkdirSync(path.dirname(path.join(dist, rel)), { recursive: true });
      fs.writeFileSync(path.join(dist, rel), html);
    };

    // The framework's own plumbing, as the build emits it…
    for (const route of ['signin', 'app', 'account', 'dashboard/account', 'payment/checkout', 'portal/email-preferences']) {
      write(`${route}/index.html`, PAGE(route, `<p>Framework ${route}</p>`));
    }
    // …and a page the BRAND wrote.
    write('guides/getting-started/index.html', PAGE('Getting started', '<p>Brand-authored guide</p>'));

    const stats = await translate({
      root,
      outDir: dist,
      // No route list whatsoever: a brand should not have to name any of this
      config: { brand: { name: 'MiniCo', url: 'https://mini.co' }, translation: { languages: ['es'] } },
      send: fakeSend([]),
    });

    // Never a provider call, and (this run points at no packaged cache) never a
    // copy either. What a packaged cache does for these routes is
    // packaged-defaults.test.js's story.
    for (const route of ['signin', 'app', 'account', 'dashboard/account', 'payment/checkout', 'portal/email-preferences']) {
      assert.ok(!fs.existsSync(path.join(dist, 'es', route)), `/${route} is a framework default page: never sent to the provider`);
    }
    assert.ok(fs.existsSync(path.join(dist, 'es', 'guides', 'getting-started', 'index.html')), 'the brand page still translates');
    assert.strictEqual(stats.pages, 1, 'exactly one page was translatable');
  });

  test('a brand redirect page is never sent to the provider, and links to it stay on the source route', async () => {
    const { root, dist } = stage();
    const write = (rel, html) => {
      fs.mkdirSync(path.dirname(path.join(dist, rel)), { recursive: true });
      fs.writeFileSync(path.join(dist, rel), html);
    };
    write('go/index.html', `<!doctype html><html lang="en" dir="ltr"><head>
<title>Forwarding you</title>
<meta name="robots" content="noindex"/>
<link rel="canonical" href="https://dest.example/x"/>
</head><body><p>Taking you there now</p>
<div id="redirect-config" style="display: none;" data-url="https://dest.example/x" data-querystring="" data-site-url="https://mini.co" data-environment="production"></div>
</body></html>`);
    write('guide/index.html', PAGE('Guide', '<p>The brand guide</p><a href="/go">Go there</a>'));
    const sent = [];
    const send = async (request) => {
      sent.push(...JSON.parse(request.user.slice(request.user.indexOf('\n\n') + 2)));
      return fakeSend([])(request);
    };

    // No route list: the framework default covers /go
    await translate({ root, outDir: dist, config: { brand: CONFIG.brand, translation: { languages: ['es'] } }, send });

    assert.ok(sent.includes('The brand guide'), 'the pass did reach the provider for a brand page');
    assert.ok(!sent.includes('Taking you there now') && !sent.includes('Forwarding you'), 'never for the redirect page\'s strings');
    assert.ok(!fs.existsSync(path.join(dist, 'es', 'go', 'index.html')), 'and it gets no language copy');
    const guide = fs.readFileSync(path.join(dist, 'es', 'guide', 'index.html'), 'utf8');
    assert.ok(guide.includes('href="/go"') && !guide.includes('href="/es/go"'), 'the translated guide still links /go');
  });

  test('a page on the redirect layout through another layout (the built /careers) is never sent to the provider', async () => {
    const pages = await buildWith(miniData, {}, 'translate-careers');
    const root = mkTmp('omega-wtr-');
    const dist = path.join(root, 'dist');
    fs.mkdirSync(path.join(dist, 'careers'), { recursive: true });
    fs.writeFileSync(path.join(dist, 'careers', 'index.html'), pages.get('/careers'));
    const sent = [];

    await translate({
      root, outDir: dist, config: { brand: CONFIG.brand, translation: { languages: ['es'] } },
      send: async (request) => { sent.push(request); return fakeSend([])(request); },
    });

    assert.strictEqual(sent.length, 0, 'the provider is never asked');
    assert.ok(!fs.existsSync(path.join(dist, 'es', 'careers')), 'and /careers gets no language copy');
  });

  test('translateSite: only-filter limits the run to one page', async () => {
    const { root, dist } = stage();
    const calls = [];

    const stats = await translate({ root, outDir: dist, config: CONFIG, send: fakeSend(calls), only: 'about' });

    assert.strictEqual(stats.pages, 1);
    assert.ok(fs.existsSync(path.join(dist, 'es', 'about', 'index.html')));
    assert.ok(!fs.existsSync(path.join(dist, 'es.html')), 'home not translated under only-filter');
  });

  test('translateSite: provider failure ships the pair untranslated, unadvertised, and warns loudly', async () => {
    const { root, dist } = stage();
    const warnings = [];

    const stats = await translate({
      root, outDir: dist, config: CONFIG,
      logger: { log: () => {}, warn: (m) => warnings.push(m), error: () => {} },
      send: async ({ user }) => {
        const lang = user.match(/^Target language: (\S+)/)[1];
        if (lang === 'ar') {
          throw new Error('boom');
        }
        const payload = JSON.parse(user.slice(user.indexOf('\n\n') + 2));
        return { text: JSON.stringify(payload.map((s) => (s === CONTROL ? s : `${s.trim()}·es`))), usage: {} };
      },
    });

    assert.ok(stats.failures.length >= 1);
    assert.ok(stats.failures.every((f) => f.startsWith('ar ')), 'only ar failed');

    // No mixed-language copy, and no dead link either: the ar pair lands the
    // SOURCE page at its path, like a cold cache under cachedOnly, with its
    // <html lang dir> naming the text it carries (English, so ltr, not ar's rtl)
    for (const rel of ['ar.html', path.join('ar', 'about', 'index.html')]) {
      const copy = fs.readFileSync(path.join(dist, rel), 'utf8');
      assert.ok(!copy.includes('·'), `${rel}: source text only, never half-translated`);
      assert.ok(copy.includes('<html lang="en" dir="ltr"'), `${rel}: lang and dir name the source text`);
      assert.ok(!copy.includes('hreflang="ar"') && !copy.includes('hreflang="es"'), `${rel}: an untranslated copy advertises nothing`);
    }
    const arHome = fs.readFileSync(path.join(dist, 'ar.html'), 'utf8');
    assert.ok(arHome.includes('Grow faster with MiniCo'), 'the source copy');
    assert.ok(arHome.includes('href="/ar/about"'), 'its links stay in the ar link graph');
    assert.deepStrictEqual(danglingLanguageLinks(dist, ['es', 'ar']), [], 'no language link dangles');

    // The failure is loud, naming the page and the language
    const loud = warnings.filter((m) => m.includes('[ar]') && m.includes('boom') && /untranslated/i.test(m));
    assert.strictEqual(loud.length, 2, 'both translatable pages warn by page + language');
    assert.strictEqual(stats.failures.length, 2);

    // es still ships, and it never advertises the language that failed
    const es = fs.readFileSync(path.join(dist, 'es.html'), 'utf8');
    assert.ok(es.includes('Grow faster with MiniCo·es'));
    assert.ok(es.includes('hreflang="es"'));
    assert.ok(!es.includes('hreflang="ar"'), 'a failed language is never advertised');

    const original = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
    assert.ok(!original.includes('hreflang="ar"'), 'the original stays honest too');
  });

  test('translateSite: an untranslated copy says noindex alone, and a translated copy stays indexed under its own canonical', async () => {
    const { root, dist } = stage();
    const config = { ...CONFIG, translation: { ...CONFIG.translation, languages: ['es'] } };
    const refuse = async () => { throw new Error('cachedOnly must never call the provider'); };
    const robots = (rel) => [...fs.readFileSync(path.join(dist, rel), 'utf8').matchAll(/<meta name="robots" content="([^"]*)"/g)].map((m) => m[1]);
    const canonicals = (rel) => [...fs.readFileSync(path.join(dist, rel), 'utf8').matchAll(/<link\b[^>]*\brel="canonical"[^>]*>/g)]
      .map(([tag]) => tag.match(/href="([^"]*)"/)[1]);

    // Warm es for /about only, so the cache-only pass translates it and ships the home untranslated
    await translate({ root, outDir: dist, config, send: fakeSend([]), only: 'about' });
    await translate({ root, outDir: dist, config, cachedOnly: true, send: refuse });

    assert.deepStrictEqual(robots('es.html'), ['noindex'], 'the untranslated home copy carries one robots tag, and it says noindex');
    assert.deepStrictEqual(canonicals('es.html'), [], 'the untranslated home copy names no canonical beside its noindex');

    const about = path.join('es', 'about', 'index.html');
    assert.deepStrictEqual(robots(about), ['index'], 'the translated copy is its own page and stays indexed');
    assert.deepStrictEqual(canonicals(about), ['https://mini.co/es/about'], 'the translated copy carries one canonical, its own URL');
  });

  test('translateSite: a copy advertises only the languages actually produced', async () => {
    const { root, dist } = stage();
    const refuse = async () => { throw new Error('cachedOnly must never call the provider'); };

    // Warm es for /about only, then run cachedOnly with ar configured but cold
    await translate({ root, outDir: dist, config: { ...CONFIG, translation: { languages: ['es'] } }, send: fakeSend([]), only: 'about' });
    const stats = await translate({ root, outDir: dist, config: CONFIG, cachedOnly: true, send: refuse });

    assert.strictEqual(stats.pages, 1);
    assert.ok(stats.skippedCold.includes('ar /about'), 'ar is cold for about');

    const copy = fs.readFileSync(path.join(dist, 'es', 'about', 'index.html'), 'utf8');
    assert.ok(copy.includes('hreflang="es"'), 'the copy advertises itself');
    assert.ok(!copy.includes('hreflang="ar"'), 'the copy never advertises a language that was not produced');
    assert.ok(!copy.includes('og:locale:alternate" content="ar_AR"'), 'no og:locale alternate for a skipped language');
  });

  test('translateSite: a warm second pass leaves every copy one alternate per language', async () => {
    const { root, dist } = stage();
    const warm = async () => { throw new Error('a warm cache never calls the provider'); };

    await translate({ root, outDir: dist, config: CONFIG, send: fakeSend([]) });
    const rerun = await translate({ root, outDir: dist, config: CONFIG, send: warm });
    assert.deepStrictEqual(rerun.failures, [], 'es and ar are produced on the second pass too');

    const others = { es: ['ar_AR', 'en_US'], ar: ['en_US', 'es_ES'] };
    for (const lang of ['es', 'ar']) {
      for (const rel of [`${lang}.html`, path.join(lang, 'about', 'index.html')]) {
        const { hreflang, locales } = alternatesOf(dist, rel);
        assert.deepStrictEqual(hreflang, ['ar', 'en', 'es', 'x-default'], `${rel}: x-default, en, es and ar exactly once each`);
        assert.deepStrictEqual(locales, others[lang], `${rel}: one og:locale:alternate per other locale, exactly once`);
      }
    }
  });

  test('translateSite: a second pass with ar gone cold leaves its untranslated copy unadvertised', async () => {
    const { root, dist } = stage();
    const refuse = async () => { throw new Error('cachedOnly must never call the provider'); };

    await translate({ root, outDir: dist, config: CONFIG, send: fakeSend([]) });
    const first = alternatesOf(dist, 'index.html').hreflang;
    assert.ok(first.includes('es') && first.includes('ar'), 'the original carries es and ar after the first pass');

    // ar's cache is gone, so the cachedOnly pass ships ar untranslated
    fs.rmSync(path.join(root, 'translations', 'ar'), { recursive: true, force: true });
    const stats = await translate({ root, outDir: dist, config: CONFIG, cachedOnly: true, send: refuse });
    assert.ok(stats.skippedCold.includes('ar /'), 'ar is cold for the home');
    assert.ok(stats.skippedCold.includes('ar /about'), 'ar is cold for about');

    for (const rel of ['ar.html', path.join('ar', 'about', 'index.html')]) {
      const { hreflang, locales } = alternatesOf(dist, rel);
      assert.deepStrictEqual(hreflang, ['en', 'x-default'], `${rel}: only the x-default and en tags the build emits`);
      assert.deepStrictEqual(locales, [], `${rel}: no og:locale:alternate`);
    }
  });

  test('translateSite: a second pass whose config dropped ar advertises ar nowhere', async () => {
    const { root, dist } = stage();
    const warm = async () => { throw new Error('a warm cache never calls the provider'); };

    await translate({ root, outDir: dist, config: CONFIG, send: fakeSend([]) });
    assert.ok(alternatesOf(dist, 'index.html').hreflang.includes('ar'), 'the original carries ar after the first pass');

    await translate({ root, outDir: dist, config: { ...CONFIG, translation: { ...CONFIG.translation, languages: ['es'] } }, send: warm });

    for (const rel of ['index.html', 'es.html']) {
      const { hreflang, locales } = alternatesOf(dist, rel);
      assert.ok(!hreflang.includes('ar'), `${rel}: no hreflang="ar"`);
      assert.ok(!locales.includes('ar_AR'), `${rel}: no og:locale:alternate for ar`);
      assert.ok(hreflang.includes('es'), `${rel}: es is still advertised`);
    }
  });

  test('translateSite: a second pass with every language cold leaves the originals advertising only x-default and en', async () => {
    const { root, dist } = stage();
    const refuse = async () => { throw new Error('cachedOnly must never call the provider'); };

    await translate({ root, outDir: dist, config: CONFIG, send: fakeSend([]) });
    const first = alternatesOf(dist, 'index.html').hreflang;
    assert.ok(first.includes('es') && first.includes('ar'), 'the original carries es and ar after the first pass');

    // Both caches gone, so the cachedOnly pass produces no language at all
    for (const lang of ['es', 'ar']) {
      fs.rmSync(path.join(root, 'translations', lang), { recursive: true, force: true });
    }
    const stats = await translate({ root, outDir: dist, config: CONFIG, cachedOnly: true, send: refuse });
    assert.strictEqual(stats.pages, 0, 'nothing translated on the cold pass');

    for (const rel of ['index.html', path.join('about', 'index.html')]) {
      const { hreflang, locales } = alternatesOf(dist, rel);
      assert.deepStrictEqual(hreflang, ['en', 'x-default'], `${rel}: only the x-default and en tags the build emits`);
      assert.deepStrictEqual(locales, [], `${rel}: no og:locale:alternate`);
    }
  });

  test('translateSite: a warm third pass leaves the pages byte-identical to the second', async () => {
    const { root, dist } = stage();
    const warm = async () => { throw new Error('a warm cache never calls the provider'); };
    const read = (rel) => fs.readFileSync(path.join(dist, rel), 'utf8');

    await translate({ root, outDir: dist, config: CONFIG, send: fakeSend([]) });
    await translate({ root, outDir: dist, config: CONFIG, send: warm });
    const second = { original: read('index.html'), es: read('es.html') };

    await translate({ root, outDir: dist, config: CONFIG, send: warm });
    assert.strictEqual(read('index.html'), second.original, 'index.html: a rerun changes nothing');
    assert.strictEqual(read('es.html'), second.es, 'es.html: a rerun changes nothing');
  });

  test('translateSite: disabled config skips cleanly', async () => {
    const { root, dist } = stage();

    const stats = await translate({ root, outDir: dist, config: { brand: { name: 'X' } }, send: async () => {} });
    assert.strictEqual(stats.skipped, true);
  });

  test('translateSite: cachedOnly never calls the provider and ships cold pairs untranslated, unadvertised', async () => {
    const { root, dist } = stage();
    const refuse = async () => { throw new Error('cachedOnly must never call the provider'); };
    const wipeCopies = () => ['es', 'ar', 'es.html', 'ar.html'].forEach((rel) => fs.rmSync(path.join(dist, rel), { recursive: true, force: true }));

    // Everything cold: nothing translated, zero provider calls, yet every pair
    // lands the SOURCE page at its path, so no produced link can dangle
    const cold = await translate({ root, outDir: dist, config: CONFIG, cachedOnly: true, send: refuse });
    assert.strictEqual(cold.pages, 0);
    assert.strictEqual(cold.newStrings, 0);
    assert.ok(cold.skippedCold.includes('es /about'), 'about is reported cold for es');
    assert.ok(cold.skippedCold.includes('ar /'), 'home is reported cold for ar');
    for (const rel of ['es.html', 'ar.html', path.join('es', 'about', 'index.html'), path.join('ar', 'about', 'index.html')]) {
      assert.ok(fs.existsSync(path.join(dist, rel)), `${rel}: a cold pair still lands a copy`);
    }

    // Warm ONE page (the explicit `omega translate` path), wipe its copies…
    const calls = [];
    await translate({ root, outDir: dist, config: CONFIG, send: fakeSend(calls), only: 'about' });
    assert.ok(calls.length > 0);
    wipeCopies();

    // …then cachedOnly translates the warm page and ships the cold home untranslated
    const warm = await translate({ root, outDir: dist, config: CONFIG, cachedOnly: true, send: refuse });
    assert.strictEqual(warm.pages, 1, 'only the warmed page counts as translated');
    assert.ok(warm.skippedCold.includes('es /'), 'cold home still reported');

    // The warm page: its translated copy, advertising every produced language
    const about = fs.readFileSync(path.join(dist, 'es', 'about', 'index.html'), 'utf8');
    assert.ok(about.includes('The consumer about page·es'), 'the warm page is translated');
    assert.ok(about.includes('lang="es"'));
    assert.ok(about.includes('hreflang="es"') && about.includes('hreflang="ar"'), 'the warm copy carries its alternates');

    // The cold home: the SOURCE text at the translated path, in the language's
    // link graph, honest about its language, and advertised nowhere
    const home = fs.readFileSync(path.join(dist, 'es.html'), 'utf8');
    assert.ok(home.includes('Grow faster with MiniCo') && !home.includes('·es'), 'the source text, untranslated');
    assert.ok(home.includes('<html lang="en" dir="ltr"'), '<html lang> names the source language the text is in');
    assert.ok(home.includes('property="og:locale" content="en_US"'), 'og:locale is honest too');
    const ogUrls = [...home.matchAll(/<meta\b[^>]*property="og:url"[^>]*>/g)].map(([tag]) => tag.match(/content="([^"]*)"/)[1]);
    assert.deepStrictEqual(ogUrls, ['https://mini.co/'], 'og:url stays the source page: a share card points where the content lives');
    assert.ok(home.includes('href="/es/about"'), 'internal links rewritten into the language');
    assert.ok(home.includes('href="/signin"'), 'excluded route link untouched');
    assert.ok(!home.includes('hreflang="es"') && !home.includes('hreflang="ar"'), 'the untranslated copy advertises no alternates');
    assert.deepStrictEqual(danglingLanguageLinks(dist, ['es', 'ar']), [], 'no language link dangles');

    const original = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
    assert.ok(!original.includes('hreflang="es"') && !original.includes('hreflang="ar"'), 'the original never advertises an untranslated copy');

    const locs = [...fs.readFileSync(path.join(dist, 'sitemap.xml'), 'utf8').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    assert.ok(locs.includes('https://mini.co/es/about'), 'the translated copy is listed');
    assert.ok(!locs.includes('https://mini.co/es') && !locs.includes('https://mini.co/ar'), 'an untranslated copy is never listed');
  });

  test('translateSite: on a runner (CI set, no cachedOnly) the pass is cache-only', async () => {
    const { root, dist } = stage();

    const stats = await translateSite({
      env: ownEnv({ CI: 'true' }),
      root, outDir: dist, config: CONFIG, packagedRoot: NO_PACKAGED,
      logger: { log: () => {}, warn: () => {}, error: () => {} },
      send: async () => { throw new Error('a runner must never call the provider'); },
    });

    assert.deepStrictEqual(stats.failures, [], 'no provider call was attempted');
    assert.strictEqual(stats.newStrings, 0);
    assert.ok(stats.skippedCold.includes('es /'), 'the cold home is reported for es');
    assert.ok(stats.skippedCold.includes('ar /about'), 'the cold about is reported for ar');
    const home = fs.readFileSync(path.join(dist, 'es.html'), 'utf8');
    assert.ok(home.includes('Grow faster with MiniCo') && !home.includes('·'), 'the cold copy ships the source text');
  });

  test('`omega translate` on a runner warns about the cold page by language, as the build does', async (t) => {
    const { root } = stage('', webTarget({
      'config/omega.json5': "{ brand: { id: 'minico', name: 'MiniCo', url: 'https://mini.co' }, translation: { languages: ['es'] }, targets: { web: { type: 'web' } } }",
    }, 'omega-wtr-'));

    // The default provider's SDK, stubbed so a call is counted and fails, never reaching the service
    const sdkPath = require.resolve('@anthropic-ai/claude-agent-sdk', { paths: [path.dirname(require.resolve('../../dist/vendor/devkit/translate/index.js'))] });
    let sdkCalls = 0;
    t.after(stubModule(sdkPath, { query: () => (async function* () { sdkCalls++; yield { type: 'result', subtype: 'error_during_execution', result: 'a runner must never call the provider' }; })() }));
    const captured = captureConsole(t, ['warn']);
    t.mock.method(process, 'exit', (code) => { throw new Error(`the command exited ${code}`); });
    const cwd = process.cwd();
    t.after(() => process.chdir(cwd));
    process.chdir(root);

    assert.strictEqual(await translateCommand({ logFile: false, env: ownEnv({ CI: 'true' }) }), undefined, 'a cold page on a runner is a warning, never a failing exit');

    const warnings = captured.map((line) => stripVTControlCharacters(line));
    assert.strictEqual(sdkCalls, 0, 'a runner never calls the provider');
    assert.ok(warnings.some((line) => /\bes\b/.test(line) && line.includes('about')), `a warning names the language and the cold page: ${JSON.stringify(warnings)}`);
  });

  test('translateSite: a live pass over a warm page and a cold page sends only the cold strings and translates both', async () => {
    const { root, dist } = stage();
    const sent = [];
    const send = async (request) => {
      const payload = JSON.parse(request.user.slice(request.user.indexOf('\n\n') + 2));
      sent.push(...payload);
      return fakeSend([])(request);
    };

    // Warm /about only, then hand-edit its es entry so a cache hit is told apart from a live call
    await translate({ root, outDir: dist, config: CONFIG, send: fakeSend([]), only: 'about' });
    const aboutCache = path.join(root, 'translations', 'es', 'pages', 'about.json');
    const cache = JSON.parse(fs.readFileSync(aboutCache, 'utf8'));
    cache[hashKey('The consumer about page')] = 'La página de la empresa';
    fs.writeFileSync(aboutCache, JSON.stringify(cache));

    const stats = await translate({ root, outDir: dist, config: CONFIG, send });

    assert.deepStrictEqual(stats.failures, []);
    assert.strictEqual(stats.pages, 2);
    assert.ok(sent.includes('Grow faster with MiniCo'), 'the cold home went to the provider');
    assert.ok(!sent.includes('The consumer about page') && !sent.includes('About - MiniCo'), 'the warm page never did');

    const about = fs.readFileSync(path.join(dist, 'es', 'about', 'index.html'), 'utf8');
    assert.ok(about.includes('La página de la empresa'), 'the warm page reads its saved text');
    const home = fs.readFileSync(path.join(dist, 'es.html'), 'utf8');
    assert.ok(home.includes('Grow faster with MiniCo·es'), 'the cold page is translated live');
    const homeCache = JSON.parse(fs.readFileSync(path.join(root, 'translations', 'es', 'pages', 'home.json'), 'utf8'));
    assert.strictEqual(homeCache[hashKey('Grow faster with MiniCo')], 'Grow faster with MiniCo·es', 'the live result is saved for the commit');
  });

  test('the scaffolded build workflow carries no AI key, even with one in the target .env', () => {
    const root = mkTmp('omega-wtr-workflow-');
    fs.writeFileSync(path.join(root, '.env'), 'OPENAI_API_KEY="sk-fixture"\nANTHROPIC_API_KEY="sk-ant-fixture"\nFIXTURE_OWN_KEY="own"\n');

    scaffoldDefaults({ outputDir: root, logger: { log: () => {}, warn: () => {}, error: () => {} } });
    const workflow = fs.readFileSync(path.join(root, '.github', 'workflows', 'build.yml'), 'utf8');

    // The control: the target's own .env reached the generated secrets block
    assert.ok(workflow.includes('FIXTURE_OWN_KEY: ${{ secrets.FIXTURE_OWN_KEY }}'));
    assert.strictEqual(workflow.includes('OPENAI_API_KEY'), false, 'no OpenAI key reaches the runner');
    assert.strictEqual(workflow.includes('ANTHROPIC_API_KEY'), false, 'no Anthropic key reaches the runner');
  });

  test('translateSite: the sitemap gains every produced language URL with xhtml:link alternates', async () => {
    const { root, dist } = stage();
    const sitemapFile = path.join(dist, 'sitemap.xml');

    await translate({ root, outDir: dist, config: CONFIG, send: fakeSend([]) });

    const xml = fs.readFileSync(sitemapFile, 'utf8');
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);

    // Every produced copy is listed, and only produced ones
    assert.ok(locs.includes('https://mini.co/es'), 'es language home listed');
    assert.ok(locs.includes('https://mini.co/ar'), 'ar language home listed');
    assert.ok(locs.includes('https://mini.co/es/about'), 'es about listed');
    assert.ok(locs.includes('https://mini.co/ar/about'), 'ar about listed');
    assert.ok(!locs.some((loc) => loc.includes('/signin') && loc.includes('/es/')), 'excluded route gets no copy entry');
    assert.deepStrictEqual(locs, [...locs].sort(), 'entries stay in loc byte order');

    // Every entry of a translated set carries the full alternate set, x-default
    // at the source language: sitemap and page-level hreflang tell one story
    const entry = (loc) => xml.match(new RegExp(`<url>\\s*<loc>${escapeRegex(loc)}</loc>[\\s\\S]*?</url>`))[0];
    for (const loc of ['https://mini.co', 'https://mini.co/es', 'https://mini.co/ar']) {
      const block = entry(loc);
      assert.match(block, /<xhtml:link rel="alternate" hreflang="x-default" href="https:\/\/mini\.co"\/>/, `${loc}: x-default`);
      assert.match(block, /<xhtml:link rel="alternate" hreflang="en" href="https:\/\/mini\.co"\/>/, `${loc}: en`);
      assert.match(block, /<xhtml:link rel="alternate" hreflang="es" href="https:\/\/mini\.co\/es"\/>/, `${loc}: es`);
      assert.match(block, /<xhtml:link rel="alternate" hreflang="ar" href="https:\/\/mini\.co\/ar"\/>/, `${loc}: ar`);
    }
    assert.match(entry('https://mini.co/es/about'), /hreflang="ar" href="https:\/\/mini\.co\/ar\/about"\/>/, 'about copy names its sibling');

    // An untranslated page keeps a plain entry
    assert.ok(!entry('https://mini.co/signin').includes('xhtml:link'), 'untranslated page gets no alternates');

    // Copies inherit the source entry's metadata
    assert.match(entry('https://mini.co/es'), /<priority>1\.0<\/priority>/, 'language home inherits the home priority');

    // Idempotent: a second pass neither duplicates entries nor alternates
    await translate({ root, outDir: dist, config: CONFIG, send: async () => { throw new Error('warm cache'); } });
    const second = fs.readFileSync(sitemapFile, 'utf8');
    assert.strictEqual([...second.matchAll(/<loc>https:\/\/mini\.co\/es<\/loc>/g)].length, 1, 'no duplicate copy entry');
    assert.strictEqual([...second.matchAll(/hreflang="es" href="https:\/\/mini\.co\/es"/g)].length, 3, 'no duplicate alternates');
  });

  test('translateSite: an unproduced language appears nowhere in the sitemap', async () => {
    const { root, dist } = stage();
    const sitemapFile = path.join(dist, 'sitemap.xml');

    // ar fails at the provider; es ships
    await translate({
      root, outDir: dist, config: CONFIG,
      send: async ({ user }) => {
        const lang = user.match(/^Target language: (\S+)/)[1];
        if (lang === 'ar') {
          throw new Error('boom');
        }
        const payload = JSON.parse(user.slice(user.indexOf('\n\n') + 2));
        return { text: JSON.stringify(payload.map((s) => (s === CONTROL ? s : `${s.trim()}·es`))), usage: {} };
      },
    });

    const xml = fs.readFileSync(sitemapFile, 'utf8');
    assert.ok(xml.includes('<loc>https://mini.co/es</loc>'), 'the produced language is listed');
    assert.ok(!xml.includes('/ar'), 'a failed language is never listed or advertised');
    assert.ok(!xml.includes('hreflang="ar"'), 'no alternate for a language that was never written');

    // A stale copy entry from an earlier run is dropped when the language stops
    // being produced (the sitemap owns no lie either)
    await translate({
      root, outDir: dist, config: { ...CONFIG, translation: { languages: ['ar'] } },
      cachedOnly: true, send: async () => { throw new Error('no calls'); },
    });
    const after = fs.readFileSync(sitemapFile, 'utf8');
    assert.ok(!after.includes('/es'), 'entries for a no-longer-produced language are removed');
  });

  test('translateSite: a MOUNTED site composes prefix-then-lang in hrefs, alternates and the sitemap', async () => {
    const { root, dist } = stage('/workkit');

    await translate({ root, outDir: dist, config: MOUNTED_CONFIG, send: fakeSend([]) });

    // 1. Page hrefs: the lang segment goes AFTER the base path, and an excluded
    //    route is still recognized through the prefix
    const es = fs.readFileSync(path.join(dist, 'es.html'), 'utf8');
    assert.ok(es.includes('href="/workkit/es/about"'), 'a mounted link keeps its prefix and gains the lang after it');
    assert.ok(es.includes('href="/workkit/signin"'), 'the excluded route is recognized under the prefix, link untouched');
    assert.ok(!es.includes('/es/workkit'), 'the lang segment never lands at the domain root');
    assert.ok(es.includes('href="https://external.example/x"'), 'external links stay external');

    // 2. Localized chrome + hreflang alternates, on the copy and stitched back
    //    into the original
    assert.ok(es.includes('<link rel="canonical" href="https://mini.co/workkit/es"'), 'canonical mounted');
    assert.ok(es.includes('content="https://mini.co/workkit/es"'), 'og:url mounted');
    assert.ok(es.includes('href="https://mini.co/workkit/ar" hreflang="ar"'), 'the copy names its sibling under the base path');

    const original = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
    assert.ok(original.includes('href="https://mini.co/workkit/es" hreflang="es"'), 'the original advertises the mounted copy');
    assert.ok(!original.includes('https://mini.co/es'), 'no alternate points at the domain root');
    assert.ok(!/workkit\/workkit/.test(`${es}${original}`), 'an absolute URL is never prefixed twice: it comes from brand.url');

    // 3. The sitemap tells the same story, and re-running does not duplicate it
    //    (a mounted copy entry is recognized as one on the next pass)
    const sitemapFile = path.join(dist, 'sitemap.xml');
    const xml = fs.readFileSync(sitemapFile, 'utf8');
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    assert.ok(locs.includes('https://mini.co/workkit/es/about'), 'the copy is listed under the base path');
    assert.ok(locs.includes('https://mini.co/workkit/ar'), 'the language home too');
    assert.ok(!locs.some((loc) => loc.includes('/es/workkit')), 'never the wrong way round');
    assert.match(xml, /hreflang="es" href="https:\/\/mini\.co\/workkit\/es"\/>/, 'sitemap alternates mounted');
    assert.ok(!xml.includes('workkit/workkit'), 'sitemap URLs are never prefixed twice either');

    await translate({ root, outDir: dist, config: MOUNTED_CONFIG, send: async () => { throw new Error('warm cache'); } });
    const second = fs.readFileSync(sitemapFile, 'utf8');
    assert.strictEqual([...second.matchAll(/<loc>https:\/\/mini\.co\/workkit\/es<\/loc>/g)].length, 1, 'no duplicate copy entry on a second pass');
  });

  test('translateSite: an UNMOUNTED site composes its language URLs at the site root, with no prefix', async () => {
    const { root, dist } = stage();

    await translate({ root, outDir: dist, config: CONFIG, send: fakeSend([]) });

    const es = fs.readFileSync(path.join(dist, 'es.html'), 'utf8');
    assert.ok(es.includes('href="/es/about"'), 'href: the lang segment sits at the site root');
    assert.ok(es.includes('href="/signin"'), 'excluded route link untouched');
    assert.ok(es.includes('<link rel="canonical" href="https://mini.co/es"'), 'canonical unchanged');
    assert.ok(es.includes('href="https://mini.co/ar" hreflang="ar"'), 'alternate unchanged');

    const xml = fs.readFileSync(path.join(dist, 'sitemap.xml'), 'utf8');
    assert.ok(xml.includes('<loc>https://mini.co/es/about</loc>'), 'sitemap entry unchanged');
    assert.match(xml, /hreflang="es" href="https:\/\/mini\.co\/es"\/>/, 'sitemap alternate unchanged');
  });

  test('updateSitemap: a loc with query-string ampersands stays valid XML, and an unproduced prefixed entry is dropped with a warning', () => {
    const { updateSitemap } = require('../../dist/translate/sitemap.js');
    const root = mkTmp('omega-sitemap-');
    const sitemapFile = path.join(root, 'sitemap.xml');
    fs.writeFileSync(sitemapFile, [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
      SITEMAP_ENTRY('https://mini.co/search?a=1&amp;b=2', '0.5'),
      SITEMAP_ENTRY('https://mini.co/it/legacy', '0.5'),
      '</urlset>',
      '',
    ].join('\n'));

    const warns = [];
    const count = updateSitemap({
      outDir: root,
      baseUrl: 'https://mini.co',
      defaultLang: 'en',
      produced: new Map([['search?a=1&b=2', ['es']]]),
      logger: { warn: (message) => warns.push(message) },
    });

    const xml = fs.readFileSync(sitemapFile, 'utf8');
    assert.strictEqual(count, 1);
    assert.ok(xml.includes('<loc>https://mini.co/es/search?a=1&amp;b=2</loc>'), 'the cloned loc re-escapes the ampersand');
    assert.ok(xml.includes('href="https://mini.co/es/search?a=1&amp;b=2"'), 'alternate hrefs re-escape too');
    assert.ok(!/&(?!amp;|lt;|gt;|quot;|#)/.test(xml), 'no bare ampersand survives anywhere');
    assert.strictEqual(warns.length, 1, 'the dropped, never-re-emitted /it/legacy entry warns');
    assert.ok(warns[0].includes('https://mini.co/it/legacy'), 'the warning names the lost loc');
  });
});
