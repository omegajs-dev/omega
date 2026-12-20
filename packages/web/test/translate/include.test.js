/**
 * `translation.include`, the glob list that says which page routes get
 * translated.
 *
 * Two halves, both here:
 *   - the MATCHER (`routeIncluded`): gitignore order, so the LAST pattern that
 *     matches wins, `!` negates, no match at all is excluded;
 *   - the WIRING: the route list, the framework's own derived exclusions and
 *     the per-page `translation.include` stamp meeting in `translateSite`.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv } = require('@omega.js/web/test');
const { CI_FLAGS } = require('../../dist/vendor/devkit/ci.js');

const { routeIncluded, configInclude, readTranslateStamp } = require('../../dist/translate/route-include.js');
const { TRANSLATION_INCLUDE_DEFAULT } = require('../../dist/vendor/config/schema.js');
const { validateConfig } = require('../../dist/vendor/config/validate.js');
const { translateSite } = require('../../dist/translate/index.js');
const { CONTROL } = require('../../dist/vendor/devkit/translate/index.js');
const { buildSite, miniData, BARE, MINI } = require('../lib/build.js');
const { ownSite } = require('../lib/own-site.js');

// ─── The wiring ──────────────────────────────────────────────────────────────

const NO_PACKAGED = path.join(mkTmp('omega-packaged-'), 'absent');
// A runner makes every pass cache-only, so each pass here reads an env with no CI flag.
const translate = (options) => translateSite({ send, packagedRoot: NO_PACKAGED, env: ownEnv(CI_FLAGS), ...options });

const PAGE = (title, body, stamp = '') => `<!doctype html><html lang="en" dir="ltr"${stamp ? ` data-omega-translate="${stamp}"` : ''}><head>
<title>${title}</title>
<link rel="canonical" href="https://mini.co/"/>
</head><body>${body}</body></html>`;

/** Stage a dist with a home page, a docs page, a blog post and a stamped pair. */
function stage() {
  const scratch = mkTmp('omega-translate-include-');
  const dist = path.join(scratch, 'dist');
  const write = (rel, html) => {
    fs.mkdirSync(path.join(dist, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(dist, rel), html);
  };

  write('index.html', PAGE('Home', '<p>Welcome</p><a href="/blog/post-1">Post</a>'));
  write('docs/api/index.html', PAGE('API', '<p>The API</p>'));
  write('blog/post-1/index.html', PAGE('Post one', '<p>First post</p>'));
  write('blog/post-2/index.html', PAGE('Post two', '<p>Second post</p>', 'true'));
  write('docs/secret/index.html', PAGE('Secret', '<p>Not for translation</p>', 'false'));

  return { scratch, dist };
}

const CONFIG = (translation) => ({
  url: 'https://mini.co',
  brand: { name: 'MiniCo', url: 'https://mini.co' },
  translation: { languages: ['es'], ...translation },
});

/** Fake provider: suffixes each string with the target language. */
const send = async ({ user }) => {
  const lang = user.match(/^Target language: (\S+)/)[1];
  const payload = JSON.parse(user.slice(user.indexOf('\n\n') + 2));

  return { text: JSON.stringify(payload.map((value) => (value === CONTROL ? value : `${value.trim()}·${lang}`))), usage: { input: 1, output: 1 } };
};

// ─── The build half of the stamp ─────────────────────────────────────────────

const bareData = JSON.parse(fs.readFileSync(path.join(BARE, 'site-data.json'), 'utf8'));

/** A consumer whose `pages/` carries one page with the given frontmatter. */
function makePage(frontmatter) {
  const consumerDir = path.join(mkTmp('omega-translate-page-'), 'src');
  fs.mkdirSync(path.join(consumerDir, 'pages'), { recursive: true });
  fs.writeFileSync(path.join(consumerDir, 'pages', 'index.html'), [
    '---',
    'layout: frontend/core/base',
    'permalink: /',
    ...frontmatter,
    '---',
    '<section><h2>Body</h2></section>',
    '',
  ].join('\n'));

  return consumerDir;
}

describe('translate-include', () => {
  // ─── The matcher ─────────────────────────────────────────────────────────────
  test('routeIncluded: the framework default translates everything but the blog', () => {
    const patterns = TRANSLATION_INCLUDE_DEFAULT;

    assert.strictEqual(routeIncluded('', patterns), true, 'the home page');
    assert.strictEqual(routeIncluded('docs/api', patterns), true);
    assert.strictEqual(routeIncluded('pricing', patterns), true);

    // `blog/**` covers the folder ITSELF, not only what is under it: the same
    // subtree semantics the exclusion sets have always had.
    assert.strictEqual(routeIncluded('blog', patterns), false, 'the listing itself');
    assert.strictEqual(routeIncluded('blog/post-1', patterns), false);
    assert.strictEqual(routeIncluded('blog/page/2', patterns), false);
    assert.strictEqual(routeIncluded('blogroll', patterns), true, 'a SEGMENT, never a bare prefix');
  });

  test('routeIncluded: a brand list replaces the default outright, nothing else is translated', () => {
    const patterns = ['docs/**'];

    assert.strictEqual(routeIncluded('docs', patterns), true);
    assert.strictEqual(routeIncluded('docs/api', patterns), true);
    assert.strictEqual(routeIncluded('', patterns), false, 'the home page is out when the list does not name it');
    assert.strictEqual(routeIncluded('pricing', patterns), false);
  });

  test('routeIncluded: the LAST matching pattern wins, in either direction', () => {
    // A negation after a positive excludes…
    assert.strictEqual(routeIncluded('blog/post-1', ['**', '!blog/**']), false);
    // …and a positive after a negation puts one subtree back.
    assert.strictEqual(routeIncluded('blog/post-1', ['**', '!blog/**', 'blog/post-1']), true);
    assert.strictEqual(routeIncluded('blog/post-2', ['**', '!blog/**', 'blog/post-1']), false);
  });

  test('routeIncluded: routes and patterns normalize the same way, slashes and all', () => {
    assert.strictEqual(routeIncluded('/docs/api/', ['docs/**']), true);
    assert.strictEqual(routeIncluded('docs/api', ['/docs/**']), true);
    assert.strictEqual(routeIncluded('docs', ['!/docs', '**']), true, 'order, not specificity');
  });

  test('routeIncluded: `true` is every route and `false` is none, the home page included', () => {
    for (const route of ['', 'docs/api', 'blog/page/2']) {
      assert.strictEqual(routeIncluded(route, true), true, `true includes "${route}"`);
      assert.strictEqual(routeIncluded(route, false), false, `false leaves out "${route}"`);
    }
  });

  test('configInclude: an absent value is the framework default, any stated one stands', () => {
    assert.deepStrictEqual(configInclude({}), TRANSLATION_INCLUDE_DEFAULT);
    assert.deepStrictEqual(configInclude({ translation: {} }), TRANSLATION_INCLUDE_DEFAULT);
    assert.deepStrictEqual(configInclude({ translation: { include: ['docs/**'] } }), ['docs/**']);
    assert.strictEqual(configInclude({ translation: { include: false } }), false);
    assert.strictEqual(routeIncluded('anything', configInclude({ translation: { include: [] } })), false);
  });

  test('config `translation.include` takes true, false or a list, and refuses anything else naming the types', () => {
    const errors = (include) => validateConfig({ ...bareData, translation: { include } }, { target: 'web' }).errors
      .filter((error) => error.includes('translation.include'));

    assert.deepStrictEqual(errors(true), []);
    assert.deepStrictEqual(errors(false), []);
    assert.deepStrictEqual(errors(['docs/**']), []);
    assert.match(errors('yes').join('\n'), /expected boolean\|array/);
  });

  // ─── The page stamp ──────────────────────────────────────────────────────────
  test('readTranslateStamp: the <html> stamp a page carrying `translation.include` ships', () => {
    assert.strictEqual(readTranslateStamp('<!doctype html><html lang="en" data-omega-translate="true">'), true);
    assert.strictEqual(readTranslateStamp('<!doctype html><html lang="en" data-omega-translate="false">'), false);
    assert.strictEqual(readTranslateStamp('<!doctype html><html data-omega-translate=false>'), false, 'minified, unquoted');
    assert.strictEqual(readTranslateStamp('<!doctype html><html lang="en">'), null, 'no stamp is no opinion');
  });

  test('the default list keeps the blog off the provider and translates everything else', async () => {
    const { scratch, dist } = stage();
    const stats = await translate({ root: scratch, outDir: dist, config: CONFIG() });

    // The language HOME lands as es.html, a FILE (translate/index.js), never
    // an es/index.html.
    assert.ok(fs.existsSync(path.join(dist, 'es.html')), 'the home page is translated');
    assert.ok(fs.existsSync(path.join(dist, 'es', 'docs', 'api', 'index.html')), 'a docs page is translated');
    assert.ok(!fs.existsSync(path.join(dist, 'es', 'blog', 'post-1')), 'the blog is out by default');
    assert.ok(stats.pages > 0, 'the pass ran');

    // A link to an excluded route is left alone, the same guard the framework
    // routes get.
    const es = fs.readFileSync(path.join(dist, 'es.html'), 'utf8');
    assert.ok(es.includes('href="/blog/post-1"'), 'the excluded route link is not rewritten');
  });

  test('a page\'s own `translation.include` wins over the list, both directions', async () => {
    const { scratch, dist } = stage();
    await translate({ root: scratch, outDir: dist, config: CONFIG() });

    assert.ok(fs.existsSync(path.join(dist, 'es', 'blog', 'post-2', 'index.html')), 'an opted-IN blog post is translated');
    assert.ok(!fs.existsSync(path.join(dist, 'es', 'docs', 'secret')), 'an opted-OUT docs page is not');
  });

  test('a brand list REPLACES the default, so only what it names is translated', async () => {
    const { scratch, dist } = stage();
    await translate({ root: scratch, outDir: dist, config: CONFIG({ include: ['blog/**'] }) });

    assert.ok(fs.existsSync(path.join(dist, 'es', 'blog', 'post-1', 'index.html')), 'the named subtree is in');
    assert.ok(!fs.existsSync(path.join(dist, 'es.html')), 'the home page is out: the list replaced the default');
    assert.ok(!fs.existsSync(path.join(dist, 'es', 'docs', 'api')), 'and so is docs');
  });

  test('config `include: false` translates no brand page, `true` every one, and a framework page neither way', async () => {
    const translated = async (include) => {
      const { scratch, dist } = stage();
      fs.mkdirSync(path.join(dist, 'admin'), { recursive: true });
      fs.writeFileSync(path.join(dist, 'admin', 'index.html'), PAGE('Admin', '<p>Framework page</p>'));
      await translate({ root: scratch, outDir: dist, config: CONFIG({ include }) });

      return {
        home: fs.existsSync(path.join(dist, 'es.html')),
        docs: fs.existsSync(path.join(dist, 'es', 'docs', 'api', 'index.html')),
        blog: fs.existsSync(path.join(dist, 'es', 'blog', 'post-1', 'index.html')),
        admin: fs.existsSync(path.join(dist, 'es', 'admin')),
      };
    };

    assert.deepStrictEqual(await translated(false), { home: false, docs: false, blog: false, admin: false });
    assert.deepStrictEqual(await translated(true), { home: true, docs: true, blog: true, admin: false });
  });

  test('a paginated page\'s include list is answered for each built page\'s own URL', async () => {
    const consumerDir = ownSite(MINI);
    fs.writeFileSync(path.join(consumerDir, 'pages', 'digest.html'), [
      '---',
      'layout: blueprint/blog/index',
      'permalink: "/digest{% if pagination.pageNumber > 0 %}/page/{{ pagination.pageNumber | plus: 1 }}{% endif %}.html"',
      'pagination:',
      '  data: collections.posts',
      '  size: 1',
      'translation:',
      '  include: [digest, "!digest/page/**"]',
      '---',
      '',
    ].join('\n'));

    const built = await buildSite(consumerDir, miniData, { environment: 'development' }, 'translate-stamp-paginated');
    assert.strictEqual(readTranslateStamp(built.get('/digest')), true, 'page 1 is in');
    assert.strictEqual(readTranslateStamp(built.get('/digest/page/2')), false, 'page 2 is out');
  });

  test('a page\'s `translation.include` reaches the built page as the <html> stamp', async () => {
    for (const [value, expected] of [['false', false], ['true', true]]) {
      const consumerDir = makePage(['translation:', `  include: ${value}`]);

      const built = await buildSite(consumerDir, bareData, {}, `translate-stamp-${value}`);
      assert.strictEqual(readTranslateStamp(built.get('/')), expected, `include: ${value} stamps the page`);
    }
  });

  test('a page that says nothing carries no stamp, so the list decides', async () => {
    const consumerDir = makePage([]);

    const built = await buildSite(consumerDir, bareData, {}, 'translate-stamp-absent');
    assert.strictEqual(readTranslateStamp(built.get('/')), null);
  });

  // `include` is the ONE key the bare `translation:` opens: the rest of the
  // section is omega.json5 config, and a page restating it bare would reach
  // nothing at all.
  for (const [label, frontmatter] of [['a SCALAR `translation:`', ['translation: false']], ['an `include` that is no boolean or list', ['translation:', '  include: "yes"']]]) {
    test(`${label} fails the build, naming the three shapes it takes`, async () => {
      const consumerDir = makePage(frontmatter);

      await assert.rejects((() => buildSite(consumerDir, bareData, {}, 'translate-stamp-bad-shape'))(), (error) => {
        const parts = [];
        for (let node = error; node; node = node.originalError || node.cause) parts.push(node.message);
        assert.match(parts.join(' | '), /translation: \{ include: true \| false \| \[route globs\] \}/, 'the error names the shapes');
        return true;
      });
    });
  }

  test('any other key under a page\'s bare `translation:` fails the build', async () => {
    const consumerDir = makePage(['translation:', '  languages: ["es"]']);

    await assert.rejects((() => buildSite(consumerDir, bareData, {}, 'translate-stamp-stray'))(), (error) => {
      const parts = [];
      for (let node = error; node; node = node.originalError || node.cause) parts.push(node.message);
      const message = parts.join(' | ');
      assert.match(message, /`languages`/, 'the error names the stray key');
      assert.match(message, /config:/, 'and the lane it belongs in');
      return true;
    });
  });
});
