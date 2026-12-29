/**
 * Theme-contract suite: EVERY packaged theme must build the ENTIRE
 * default page set through buildSite(). A bare consumer (a few collection
 * docs, no pages) gets the full working site. Pins: page count, key URLs,
 * literal /404.html, taxonomy + collection generators, markdown legal
 * layouts, manifest-injected assets, zero unresolved Liquid, no page wider
 * than a phone, and the base-fallback contract for partial themes
 * (neobrutalism, newsflash).
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, before, casePage } = require('@omega.js/web/test');
const { buildTheme, themeOutDir, FIXTURE_VERSION } = require('../lib/contract-build.js');
const { readBuildJsFile } = require('../lib/build.js');
const { asLoaded, assetRoutes } = require('../lib/built-page.js');

const { WEB, CORE_DIR, THEMES_DIR } = require('../lib/web-target.js');

const THEMES = ['classy', 'neobrutalism', 'newsflash'];
// The phones a page must fit, in CSS pixels: a small one, and the two most people hold.
const PHONES = [320, 360, 390];
// How far a page has come as its visitor looks at it (`asLoaded`).
const MOMENTS = {
  'at its first paint': { hasSheet: false, isIn: false },
  'before its parts have come in': { isIn: false },
  'once it has loaded': {},
};
// No default page has a hero with its demo at the side, so the gallery's own stands in for a brand's.
const SIDE_HERO = '/test/sections/marketing/hero/frames/side-placement';
const HOST = 'https://contract.test';
const builds = {};

/**
 * Read a built page's HTML.
 * @param {string} theme
 * @param {string} rel - output-relative path
 * @returns {string}
 */
function page(theme, rel) {
  return fs.readFileSync(path.join(themeOutDir(theme), rel), 'utf8');
}

/**
 * The addresses of a theme's build that a live site has: every page but the ones under `/test/`.
 * @param {string} theme
 * @returns {string[]}
 */
function liveAddresses(theme) {
  return fs.globSync('**/*.html', { cwd: themeOutDir(theme) })
    .map((file) => file.split(path.sep).join('/'))
    .filter((file) => !file.startsWith('test/'))
    .map((file) => `/${file.replace(/(^|\/)index\.html$|\.html$/, '')}`)
    .sort();
}

/**
 * A theme's build in a browser of the case's own, each page with its styles and no script.
 * @param {string} theme
 * @param {string[]} addresses - the pages it answers
 * @param {object} [moment] - how far each has come, all the way unless told
 * @returns {Promise<object>} what `casePage` hands back, on none of them yet
 */
function openBuild(theme, addresses, moment) {
  const fileOf = (address) => (address === '/' ? 'index.html' : `${address.slice(1)}.html`);
  const pages = addresses.map((address) => [address, () => ({ body: asLoaded(page(theme, fileOf(address)), 'light', moment) })]);

  return casePage({ url: `${HOST}/start`, routes: { ...assetRoutes(themeOutDir(theme)), ...Object.fromEntries(pages) } });
}

/** Runs in the page: how wide it is, and the element that reaches that far, with its first words. */
async function reach() {
  await document.fonts.ready;
  const { scrollWidth } = document.documentElement;
  // A menu that waits off the screen, or a table in a box that scrolls by itself, reaches further and widens nothing
  const [{ $element }] = [...document.body.querySelectorAll('*')]
    .map(($each) => ({ $element: $each, right: $each.getBoundingClientRect().right }))
    .filter(({ right }) => right < scrollWidth + 1)
    .sort((one, other) => other.right - one.right);

  return {
    width: scrollWidth,
    by: `${[$element.localName, ...$element.classList].join('.')} "${$element.textContent.trim().replace(/\s+/g, ' ').slice(0, 40)}"`,
  };
}

/**
 * Open each page at each phone's width, and check that none is wider.
 * @param {string} theme
 * @param {string[]} addresses
 * @param {object} moment - how far each has come (`asLoaded`)
 * @returns {Promise<void>}
 */
async function assertNoneSlides(theme, addresses, moment) {
  const { page: tab } = await openBuild(theme, addresses, moment);
  const slides = [];
  for (const address of addresses) {
    await tab.goto(`${HOST}${address}`);
    // A brand writes its own words there, and they may be many
    await tab.evaluate(() => document.querySelectorAll('.omega-rowlist__meta').forEach(($text) => {
      $text.append(' A whole sentence of a brand, far longer than any phone is wide, at the end of its row.');
    }));
    for (const phone of PHONES) {
      await tab.setViewport({ width: phone, height: 800 });
      const { width, by } = await tab.evaluate(reach);
      if (width > phone) slides.push(`${address} at ${phone}: ${width} wide, by ${by}`);
    }
  }

  assert.ok(slides.length === 0, `${theme}, pages wider than the phone:\n  ${slides.join('\n  ')}`);
}

describe('contract', () => {
  // One process per theme: Eleventy's layout cache is a module singleton
  // that outlives the instance, so same-process theme builds share the FIRST
  // theme's layouts. See test/lib/contract-build.js.
  before(async () => {
    await Promise.all(THEMES.map(async (theme) => {
      builds[theme] = await buildTheme(theme);
    }));
  });

  test('every theme builds the full default page set for a bare consumer', () => {
    for (const theme of THEMES) {
      assert.ok(builds[theme].htmlCount >= 60, `${theme}: ${builds[theme].htmlCount} pages (full default set)`);
    }
    // Identical page sets across themes: fallback fills every gap. The ONE delta
    // is the showcase of each theme's RESOLVED library (its own sections' entry
    // pages, plus a frame page per demo variant), derived from the collector so
    // a new theme-only section moves both sides together.
    const { buildSectionLibrary } = require('../../dist/sections.js');
    const libSize = (...layers) => {
      const library = buildSectionLibrary({
        baseDirs: layers.map((layer) => path.join(THEMES_DIR, layer)),
      });
      return library.entries.length + library.variants.length;
    };
    assert.strictEqual(builds.neobrutalism.htmlCount, builds.classy.htmlCount, 'neobrutalism = classy page count (no own sections)');
    assert.strictEqual(builds.newsflash.htmlCount - builds.classy.htmlCount, libSize('newsflash', 'base') - libSize('base'), 'newsflash delta = its own showcase entries and their frames, nothing else');
  });

  // Eleventy's module-singleton layout cache can serve the first build's layouts
  // to the other two themes. Each homepage carries its own layout's signature
  // markup, so a leak fails here instead of a theme-agnostic suite staying green
  // over CLASSY pages.
  test('every theme renders its OWN homepage layout (no cross-build layout-cache leak)', () => {
    const markers = {
      classy: 'omega-hero', // no own index layout: the base marketing/hero section
      neobrutalism: 'neo-hero', // its own index layout
      newsflash: 'newsflash-hero', // its own index layout
    };
    for (const theme of THEMES) {
      // Markup only: the inlined critical CSS carries the shared base
      // section rules (`.omega-hero{...}`) into every theme's head, and a
      // selector in a style block is not a rendered layout
      const html = page(theme, 'index.html').replace(/<style[\s\S]*?<\/style>/g, '');
      assert.ok(html.includes(markers[theme]), `${theme}: homepage missing its own markup (${markers[theme]})`);
      for (const other of THEMES.filter((id) => id !== theme)) {
        assert.ok(!html.includes(markers[other]), `${theme}: homepage rendered ${other} markup (${markers[other]})`);
      }
    }
  });

  test('key default pages land at their real URLs', () => {
    for (const rel of [
      '404.html', 'about.html', 'pricing.html', 'signin.html',
      'contact.html', 'blog.html', 'terms.html', 'team.html',
      'careers.html', 'payment/checkout.html', 'admin.html', 'dashboard/account.html',
    ]) {
      assert.ok(fs.existsSync(path.join(themeOutDir('classy'), rel)), `classy builds ${rel}`);
    }
  });

  test('collection docs + generators: team, updates, alternatives, taxonomy', () => {
    assert.ok(page('classy', 'team/ian-wiedenman.html').includes('Ian Wiedenman'), 'team member page');
    assert.ok(page('classy', 'updates/v1.0.0.html').includes('1.0.0'), 'update page');
    assert.ok(page('classy', 'alternatives/example-competitor.html').includes('Example Competitor'), 'alternative page');
    assert.ok(page('classy', 'blog/categories/news.html').includes('Hello OMEGA'), 'category generator page lists its post');
    assert.ok(page('classy', 'blog/tags/omega.html').includes('OMEGA'), 'tag generator page');
  });

  test('markdown legal layout renders its default text as HTML (append pattern)', () => {
    const terms = page('classy', 'terms.html');
    assert.ok(terms.includes('<h2') || terms.includes('<h1'), 'legal markdown became HTML headings');
    assert.ok(terms.includes('Contract'), 'brand name templated into legal text');
  });

  // Every legal blueprint is markdown, never raw INDENTED html (which markdown
  // mangles), and carries headings (without them the page JS hides the TOC rail
  // and the document drops into its 15rem track). The three pages get the SAME
  // document treatment.
  test('every legal page gets the same document treatment as terms/privacy', () => {
    for (const theme of THEMES) {
      for (const file of ['terms.html', 'privacy.html', 'cookies.html']) {
        const html = page(theme, file);
        // Anchored on the MARKUP: the page's own sheet is inlined in the head,
        // so the bare class token first appears in a selector up there.
        const region = html.slice(html.indexOf('data-legal-doc'), html.indexOf('class="omega-legal__doc-foot'));
        // A commented-out clause is still SHIPPED bytes: a draft parked in
        // an HTML comment reaches every consumer's legal page verbatim, raw
        // markdown and all. Comments in a legal document carry no draft copy.
        const drafts = [...region.matchAll(/<!--[\s\S]*?-->/g)]
          .filter(([comment]) => comment.includes('**'))
          .map(([comment]) => comment.slice(0, 80));
        assert.deepStrictEqual(drafts, [], `${theme}/${file}: HTML comments shipping draft markdown`);
        // Comments are not rendered text: the rendered-copy checks skip them.
        const doc = region.replace(/<!--[\s\S]*?-->/g, '');

        assert.ok(html.includes('<article class="omega-legal__doc omega-prose" data-legal-doc>'), `${theme}/${file}: the document wrapper`);
        assert.ok(doc.includes('<h2>'), `${theme}/${file}: section headings, since no headings means the JS hides the rail and the doc falls into its track`);
        assert.ok(!doc.includes('**'), `${theme}/${file}: markdown emphasis resolved, never literal`);
        assert.ok(!/<p>\s*<li>/.test(doc), `${theme}/${file}: no list mangled by markdown's indented-html handling`);
        assert.ok(doc.includes('Contract'), `${theme}/${file}: brand name templated into the legal text`);
      }
    }
  });

  // Consumers cannot fix stock-chrome icon misses, so a Pro-only icon name in
  // packaged markup must break the build lane. The build's inlining pass marks
  // every unresolved name on the element it left empty.
  test('no stock page ships a missing-icon marker', () => {
    for (const theme of THEMES) {
      const outDir = themeOutDir(theme);
      const misses = [];
      for (const entry of fs.readdirSync(outDir, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.html')) continue;
        const html = fs.readFileSync(path.join(entry.parentPath, entry.name), 'utf8');
        for (const [, slug] of html.matchAll(/data-omega-icon-missing="([^"]*)"/g)) {
          misses.push(`${path.relative(outDir, path.join(entry.parentPath, entry.name))}: ${slug}`);
        }
      }
      assert.deepStrictEqual([...new Set(misses)], [], `${theme}: icon names that resolved to the fallback triangle`);
    }
  });

  test('manifest-injected assets on every theme (hashed main css/js, valid build bake)', () => {
    for (const theme of THEMES) {
      const html = page(theme, 'pricing.html');
      assert.match(html, /href="\/assets\/css\/main-[a-f0-9]{8}\.css"/, `${theme}: hashed main css linked`);
      assert.match(html, /<script type="module" src="\/assets\/js\/main-[A-Z0-9]{8}\.js"><\/script>/, `${theme}: hashed main js linked as an ESM module`);
      assert.ok(html.includes('<script src="/build.js?cb='), `${theme}: the one build snapshot is loaded`);
      assert.ok(html.includes(`data-theme-id="${theme}"`), `${theme}: active theme id in chrome`);
    }
  });

  // The ONE place web hands the client its error-reporting config. Parsed,
  // not string-matched, so a Liquid slip that renders an unparseable literal fails
  // HERE rather than as a blank page in a browser.
  test('omega.json5 `monitoring` reaches the client at its canonical home', () => {
    for (const theme of THEMES) {
      const buildJson = readBuildJsFile(path.join(themeOutDir(theme), 'build.js'));
      assert.ok(buildJson, `${theme}: the OMEGA_BUILD_JSON snapshot is present`);

      const config = buildJson.config;
      // @omega.js/client turns a DSN's presence into its own `sentry` contract, so
      // the page composes none. The organization it is set up in is the manager's.
      assert.strictEqual(config.monitoring.providers.sentry.dsn, 'https://key@o1.ingest.sentry.io/1', `${theme}: the DSN rides`);
      assert.strictEqual(config.monitoring.providers.sentry.org, undefined, `${theme}: the organization stays out of the page`);
      assert.strictEqual(config.sentry, undefined, `${theme}: and the page composes no second home for it`);
      // The release tag's version half: the WEBSITE APP's own package version, so
      // every host tags `brand.id@version` instead of falling back to buildTime.
      assert.strictEqual(config.version, FIXTURE_VERSION, `${theme}: the target's own version rides the snapshot`);
      // The wrapper is the same five keys on every OMEGA browser surface
      assert.deepStrictEqual(Object.keys(buildJson).sort(), ['builtAt', 'config', 'license', 'mode', 'package'], `${theme}: the one wrapper`);
    }
  });

  test('no packaged template carries a `### X ###` section marker', () => {
    const roots = [
      path.join(WEB, 'defaults'),
      CORE_DIR,
      THEMES_DIR,
    ];
    const offenders = [];
    for (const root of roots) {
      for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile() || !/\.(html|md)$/.test(entry.name)) continue;
        const file = path.join(entry.parentPath, entry.name);
        if (/^### .+ ###\s*$/m.test(fs.readFileSync(file, 'utf8'))) {
          offenders.push(path.relative(WEB, file));
        }
      }
    }
    assert.deepStrictEqual(offenders, [], 'files still carrying dispersal-era markers');
  });

  test('no unresolved Liquid syntax leaks into any built page', () => {
    for (const theme of THEMES) {
      const outDir = themeOutDir(theme);
      const leaks = [];
      for (const entry of fs.readdirSync(outDir, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.html')) continue;
        const file = path.join(entry.parentPath, entry.name);
        const html = fs.readFileSync(file, 'utf8');
        if (html.includes('{{ ') || html.includes('{% ') || html.includes('Liquid error')) {
          leaks.push(path.relative(outDir, file));
        }
      }
      assert.deepStrictEqual(leaks, [], `${theme}: pages with unresolved Liquid`);
    }
  });

  test('no LEGACY click-trigger class sits in built output (html/css/js)', () => {
    // The `omega-*` trigger registry has no alias for a legacy name, so a single
    // one in dist means dead markup: a class with no handler behind it.
    const legacy = ['auth-signout-btn', 'auth-signin-btn', 'uj-password-toggle'];
    for (const theme of THEMES) {
      const outDir = themeOutDir(theme);
      const offenders = [];
      for (const entry of fs.readdirSync(outDir, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile() || !/\.(html|css|js)$/.test(entry.name)) continue;
        const file = path.join(entry.parentPath, entry.name);
        const contents = fs.readFileSync(file, 'utf8');
        for (const name of legacy) {
          if (contents.includes(name)) {
            offenders.push(`${path.relative(outDir, file)} → ${name}`);
          }
        }
      }
      assert.deepStrictEqual(offenders, [], `${theme}: built files still carrying a legacy trigger class`);
    }

    // The replacements ARE in the output: otherwise the assertion above passes
    // for the wrong reason (a build that emitted no auth markup at all).
    assert.ok(page('classy', 'signin.html').includes('omega-password-toggle'), 'signin carries the password-eye trigger');
    assert.ok(page('classy', 'dashboard/account.html').includes('omega-signout'), 'the account menu carries the sign-out trigger');
  });

  for (const theme of THEMES) {
    for (const [when, moment] of Object.entries(MOMENTS)) {
      test(`no default page scrolls sideways on a phone, ${when}, nor a hero with its demo at the side: ${theme}`, async () => {
        await assertNoneSlides(theme, [...liveAddresses(theme), SIDE_HERO], moment);
      });
    }
  }

  test('a short text of a row stands on the line of its name on a phone', async () => {
    for (const theme of THEMES) {
      const { page: tab } = await openBuild(theme, ['/blog/categories']);
      await tab.setViewport({ width: 390, height: 800 });
      await tab.goto(`${HOST}/blog/categories`);
      const rows = await tab.evaluate(() => [...document.querySelectorAll('.omega-rowlist__item')].map(($row) => {
        const [name, count] = [$row.firstElementChild, $row.querySelector('.omega-rowlist__meta')].map(($text) => $text.getBoundingClientRect());
        return { name: $row.firstElementChild.textContent, sameLine: count.top < name.bottom && count.left >= name.right };
      }));

      assert.deepStrictEqual(rows, [{ name: 'Guides', sameLine: true }, { name: 'News', sameLine: true }], `${theme}: each category with its count beside it`);
    }
  });

  test('redirect module: careers renders the redirect chrome', () => {
    const careers = page('classy', 'careers.html');
    assert.ok(careers.includes('docs.google.com/forms'), 'redirect target URL present');
  });

  test('redirect shortlinks: auth + billing defaults emit their targets', () => {
    const cases = [
      ['login.html', '/signin'],
      ['register.html', '/signup'],
      ['join.html', '/signup'],
      ['forgot.html', '/reset?authSignout=true'],
      ['recover.html', '/reset?authSignout=true'],
      ['reset-password.html', '/reset?authSignout=true'],
      ['change-password.html', '/reset?authSignout=true'],
      ['cancel.html', '/dashboard/account#billing'],
      ['refund.html', '/terms'],
    ];
    for (const [file, target] of cases) {
      assert.ok(page('classy', file).includes(target), `${file} → ${target}`);
    }
  });
});
