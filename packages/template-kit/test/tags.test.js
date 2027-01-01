/**
 * tags.test.js: every tag's own rules, read off a real LiquidJS render of the
 * tag as a template writes it. register-liquid.test.js holds the adapter.
 */

const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const path = require('path');
const { Liquid } = require('liquidjs');
const { registerLiquid } = require('../src/register-liquid.js');

const FIXTURES = path.join(__dirname, 'fixtures');

/**
 * A real engine over one scope.
 * @param {object} [scope] - the variables a template reads
 * @param {object} [options] - registerLiquid's own options (site, getCollection, ...)
 * @returns {function} (template) => Promise of its output
 */
function rendererOf(scope = {}, options = {}) {
  const engine = registerLiquid(new Liquid(), options);
  return (template) => engine.parseAndRender(template, scope);
}

const words = (n) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');

// The options of a site whose only collection is `posts`
const blogOf = (posts) => ({
  getCollection: (name) => (name === 'posts' ? posts : []),
  getCollectionNames: () => ['posts'],
  site: { url: 'https://somiibo.com' },
});

describe('tags', () => {
  test('each path the package offers loads, and ./tags holds the tags by name', () => {
    const pkg = require('../package.json');
    for (const offered of Object.keys(pkg.exports)) {
      require(path.posix.join(pkg.name, offered));
    }

    const { TAGS } = require('@omega.js/template-kit/tags');
    assert.strictEqual(typeof TAGS.omega_image.render, 'function');
  });

  test('iftruthy / iffalsy follow the Ruby truthiness table (nil/false/""/0 falsy)', async () => {
    const render = rendererOf({ yes: 'x', no: '', zero: 0, off: false, n: 5 });
    const truthy = (value) => render(`{% iftruthy ${value} %}INNER{% endiftruthy %}`);
    const falsy = (value) => render(`{% iffalsy ${value} %}INNER{% endiffalsy %}`);

    assert.strictEqual(await truthy('yes'), 'INNER');
    assert.strictEqual(await truthy('n'), 'INNER');
    assert.strictEqual(await truthy('no'), '');
    assert.strictEqual(await truthy('zero'), '');
    assert.strictEqual(await truthy('off'), '');
    assert.strictEqual(await truthy('missing'), '');
    assert.strictEqual(await truthy('"literal"'), 'INNER');

    assert.strictEqual(await falsy('no'), 'INNER');
    assert.strictEqual(await falsy('zero'), 'INNER');
    assert.strictEqual(await falsy('missing'), 'INNER');
    assert.strictEqual(await falsy('yes'), '');
  });

  test('iffile gates on the injected fileExists with leading-slash normalization', async () => {
    const files = new Set(['/assets/images/hero.png']);
    const render = rendererOf({}, { fileExists: (p) => files.has(p) });
    const ifFile = (value) => render(`{% iffile ${value} %}INNER{% endiffile %}`);

    assert.strictEqual(await ifFile('"assets/images/hero.png"'), 'INNER');
    assert.strictEqual(await ifFile('"/assets/images/hero.png"'), 'INNER');
    assert.strictEqual(await ifFile('"/nope.png"'), '');

    // Bare token: falls back to the literal when the root is undefined in context
    assert.strictEqual(await ifFile('/assets/images/hero.png'), 'INNER');
  });

  test('urlmatches normalizes index.html and trailing slashes', async () => {
    const render = rendererOf({ page: { url: '/about/index.html' } });
    assert.strictEqual(await render('{% urlmatches "/about/" %}'), 'active');
    assert.strictEqual(await render('{% urlmatches "/about" %}'), 'active');
    assert.strictEqual(await render('{% urlmatches "/about/", "current" %}'), 'current');
    assert.strictEqual(await render('{% urlmatches "/pricing" %}'), '');

    const root = rendererOf({ page: { url: '/' } });
    assert.strictEqual(await root('{% urlmatches "/" %}'), 'active');
  });

  test('omega_readtime: 269 wpm, min 1, page-content default, HTML stripped', async () => {
    const readtimeOf = (content) => rendererOf({ page: { content } })('{% omega_readtime %}');

    assert.strictEqual(await readtimeOf(words(100)), '1');
    assert.strictEqual(await readtimeOf(words(600)), '3'); // ceil(600/269) = 3
    assert.strictEqual(await readtimeOf(`<script>junk junk</script><p>${words(10)}</p>`), '1');

    const fromVar = rendererOf({ description: words(300) });
    assert.strictEqual(await fromVar('{% omega_readtime description %}'), '2');

    assert.strictEqual(await rendererOf()('{% omega_readtime %}'), '1');
  });

  test('omega_fake_comments: words % 13', async () => {
    const render = rendererOf({ page: { content: words(30) } });
    assert.strictEqual(await render('{% omega_fake_comments %}'), String(30 % 13));
    assert.strictEqual(await rendererOf()('{% omega_fake_comments %}'), '0');
  });

  test('omega_external absolutizes against site.url, passes full URLs through', async () => {
    const render = rendererOf({ pageref: 'pricing' }, { site: { url: 'https://somiibo.com/' } });

    assert.strictEqual(await render('{% omega_external "pricing" %}'), 'https://somiibo.com/pricing');
    assert.strictEqual(await render('{% omega_external "/pricing" %}'), 'https://somiibo.com/pricing');
    assert.strictEqual(await render('{% omega_external pageref %}'), 'https://somiibo.com/pricing');
    assert.strictEqual(await render('{% omega_external "https://other.com/x" %}'), 'https://other.com/x');
    assert.strictEqual(await render('{% omega_external "//cdn.com/x" %}'), '//cdn.com/x');
    assert.strictEqual(await rendererOf()('{% omega_external %}'), '');
  });

  test('omega_social builds platform URLs from resolved.config.socials in scope', async () => {
    const render = rendererOf({ page: { url: '/' }, resolved: { config: { socials: { twitter: 'somiibo', tumblr: 'myblog' } } } });

    assert.strictEqual(await render('{% omega_social "twitter" %}'), 'https://twitter.com/somiibo');
    assert.strictEqual(await render('{% omega_social "tumblr" %}'), 'https://myblog.tumblr.com');
    assert.strictEqual(await render('{% omega_social "github" %}'), ''); // no handle
    assert.strictEqual(await rendererOf({ page: {} })('{% omega_social "twitter" %}'), '');
  });

  test('omega_social reads the { handle, redirect } entry form', async () => {
    const socialOf = (socials, platform) => rendererOf({ page: { url: '/' }, resolved: { config: { socials } } })(`{% omega_social "${platform}" %}`);
    assert.strictEqual(await socialOf({ twitter: 'somiibo' }, 'twitter'), 'https://twitter.com/somiibo');

    // The object form names a PROFILE with its handle; where its shortlink
    // redirects is the socials page lane's business, never sameAs's.
    const redirect = 'https://open.spotify.com/artist/1k6';
    assert.strictEqual(await socialOf({ spotify: { handle: 'somiibo', redirect } }, 'spotify'), 'https://open.spotify.com/user/somiibo');

    // Redirect-only (a platform with no URL pattern): nothing to derive.
    assert.strictEqual(await socialOf({ spotify: { redirect } }, 'spotify'), '');
  });

  test('omega_language resolves english/native names, echoes unknown codes', async () => {
    const render = rendererOf({ lang: 'es' });

    assert.strictEqual(await render('{% omega_language "es" %}'), 'Spanish');
    assert.strictEqual(await render('{% omega_language "es", "native" %}'), 'español');
    assert.strictEqual(await render('{% omega_language lang %}'), 'Spanish');
    assert.strictEqual(await render('{% omega_language "ZH", "native" %}'), '中文');
    assert.strictEqual(await render('{% omega_language "xx" %}'), 'xx');
  });

  // The tag prefixes, and that is all it does: which pages translate is the
  // build's link rewriter's to say, since only it sees the include list and
  // each page's own stamp.
  test('omega_translation_url prefixes languages, honors default + blog normalization', async () => {
    const site = { translation: { default: 'en', languages: ['en', 'es', 'fr'] } };
    const render = rendererOf({ lang: 'es', pageUrl: '/pricing' }, { site });

    assert.strictEqual(await render('{% omega_translation_url "es", "/pricing" %}'), '/es/pricing');
    assert.strictEqual(await render('{% omega_translation_url "en", "/pricing" %}'), '/pricing');
    assert.strictEqual(await render('{% omega_translation_url "es", "/" %}'), '/es');
    assert.strictEqual(await render('{% omega_translation_url "de", "/pricing" %}'), '/pricing'); // unavailable -> default
    assert.strictEqual(await render('{% omega_translation_url "es", "/blog/index.html" %}'), '/es/blog');
    assert.strictEqual(await render('{% omega_translation_url "es", "/blog/page/2.html" %}'), '/es/blog/page/2');
    assert.strictEqual(await render('{% omega_translation_url lang, pageUrl %}'), '/es/pricing');
    assert.strictEqual(await rendererOf()('{% omega_translation_url %}'), '/');
  });

  test('omega_logo prefixes SVG ids uniquely per instance', async () => {
    const render = rendererOf({}, { logos: { dir: path.join(FIXTURES, 'logos') } });

    const first = await render('{% omega_logo acme %}');
    const second = await render('{% omega_logo acme %}');

    assert.match(first, /id="acme-\d+-grad"/);
    assert.match(first, /url\(#acme-\d+-grad\)/);
    assert.match(first, /href="#acme-\d+-grad"/);
    assert.notStrictEqual(first, second); // unique prefix per render

    // missing logo -> default
    assert.ok((await render('{% omega_logo ghost %}')).includes('M320 64'));
    // no name -> empty
    assert.strictEqual(await render('{% omega_logo %}'), '');
  });

  test('omega_image builds the picture element (webp sources, max_width, webp=false, external)', async () => {
    const render = rendererOf({ img: '/assets/images/pic.png' });

    const full = await render('{% omega_image "/assets/images/pic.png", alt="Hero", class="img-fluid" %}');
    assert.ok(full.startsWith('<picture>'));
    assert.ok(full.includes('data-lazy="@srcset /assets/images/pic-320px.webp" media="(max-width: 320px)" type="image/webp"'));
    assert.ok(full.includes('data-lazy="@srcset /assets/images/pic.webp" type="image/webp"'));
    assert.ok(full.includes('data-lazy="@srcset /assets/images/pic-1024px.png" media="(max-width: 1024px)"'));
    assert.ok(full.includes('alt="Hero"'));
    assert.ok(full.includes('class="img-fluid"'));
    assert.ok(full.includes('data-lazy="@src /assets/images/pic.png"'));

    const capped = await render('{% omega_image "/assets/images/pic.png", max_width="640" %}');
    assert.ok(capped.includes('-640px.webp" type="image/webp"'));
    assert.ok(!capped.includes('-1024px'));

    const noWebp = await render('{% omega_image "/assets/images/pic.png", webp="false" %}');
    assert.ok(noWebp.includes('data-lazy="@src /assets/images/pic.png"'));
    assert.ok(!noWebp.includes('.webp'));

    const external = await render('{% omega_image "https://cdn.com/pic.png", alt="X" %}');
    assert.ok(external.startsWith('<img'));
    assert.ok(!external.includes('<picture>'));
    assert.ok(external.includes('loading="lazy"'));

    // variable src
    assert.ok((await render('{% omega_image img %}')).includes('data-lazy="@src /assets/images/pic.png"'));
    assert.strictEqual(await render('{% omega_image %}'), '');
  });

  // The whole markup: a browser takes the first source that fits, so their order and each `media` count
  for (const [label, option, sources] of [
    ['max_width 320', ', max_width="320"', [
      '<source data-lazy="@srcset /assets/images/pic-320px.webp" type="image/webp">',
      '<source data-lazy="@srcset /assets/images/pic-320px.png">',
    ]],
    ['max_width 640', ', max_width="640"', [
      '<source data-lazy="@srcset /assets/images/pic-320px.webp" media="(max-width: 320px)" type="image/webp">',
      '<source data-lazy="@srcset /assets/images/pic-640px.webp" type="image/webp">',
      '<source data-lazy="@srcset /assets/images/pic-320px.png" media="(max-width: 320px)">',
      '<source data-lazy="@srcset /assets/images/pic-640px.png">',
    ]],
    ['max_width 1024', ', max_width="1024"', [
      '<source data-lazy="@srcset /assets/images/pic-320px.webp" media="(max-width: 320px)" type="image/webp">',
      '<source data-lazy="@srcset /assets/images/pic-640px.webp" media="(max-width: 640px)" type="image/webp">',
      '<source data-lazy="@srcset /assets/images/pic-1024px.webp" type="image/webp">',
      '<source data-lazy="@srcset /assets/images/pic-320px.png" media="(max-width: 320px)">',
      '<source data-lazy="@srcset /assets/images/pic-640px.png" media="(max-width: 640px)">',
      '<source data-lazy="@srcset /assets/images/pic-1024px.png">',
    ]],
    ['no max_width', '', [
      '<source data-lazy="@srcset /assets/images/pic-320px.webp" media="(max-width: 320px)" type="image/webp">',
      '<source data-lazy="@srcset /assets/images/pic-640px.webp" media="(max-width: 640px)" type="image/webp">',
      '<source data-lazy="@srcset /assets/images/pic-1024px.webp" media="(max-width: 1024px)" type="image/webp">',
      '<source data-lazy="@srcset /assets/images/pic.webp" type="image/webp">',
      '<source data-lazy="@srcset /assets/images/pic-320px.png" media="(max-width: 320px)">',
      '<source data-lazy="@srcset /assets/images/pic-640px.png" media="(max-width: 640px)">',
      '<source data-lazy="@srcset /assets/images/pic-1024px.png" media="(max-width: 1024px)">',
      '<source data-lazy="@srcset /assets/images/pic.png" media="(min-width: 1025px)">',
    ]],
  ]) {
    test(`omega_image with ${label} lists its sizes from the smallest, the WebP ones first`, async () => {
      assert.strictEqual(await rendererOf()(`{% omega_image "/assets/images/pic.png"${option} %}`), [
        '<picture>',
        ...sources,
        '<img',
        'src="data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=="',
        'data-lazy="@src /assets/images/pic.png"',
        'alt=""',
        '>',
        '</picture>',
      ].join('\n'));
    });
  }

  test('omega_video builds video element with flag attributes and mime types', async () => {
    const render = rendererOf();
    const flags = (html) => html.match(/<video[^>]*>/)[0].match(/\b(?:autoplay|loop|muted|controls)\b/g);

    const local = await render('{% omega_video "/assets/demo.mp4", autoplay="true", muted="true" %}');
    assert.ok(local.startsWith('<div class="lazy-loading" data-lazy-load-container>'));
    assert.deepStrictEqual(flags(local).sort(), ['autoplay', 'controls', 'muted'], 'controls are on by default');
    assert.ok(local.includes('preload="metadata"'));
    assert.ok(local.includes('type="video/mp4"'));

    // No build makes sizes of a video, so a cap picks none either
    const capped = await render('{% omega_video "/assets/demo.mp4", max_width="640" %}');
    assert.deepStrictEqual(capped.match(/\/assets\/[^\s"]+/g), ['/assets/demo.mp4']);

    const noControls = await render('{% omega_video "/a.webm", controls="false" %}');
    assert.ok(!noControls.includes('controls'));
    assert.ok(noControls.includes('type="video/webm"'));

    const external = await render('{% omega_video "https://cdn.com/demo.mov" %}');
    assert.ok(external.includes('type="video/quicktime"'));
    assert.ok(external.includes('data-lazy="@src https://cdn.com/demo.mov"'));
  });

  test('omega_member resolves team docs: name/url/path/image/image-tag/dynamic', async () => {
    const team = [
      { id: '/team/ian-wieds', url: '/team/ian-wieds', data: { member: { name: 'Ian Wieds', role: 'Founder' } } },
      {
        id: '/team/sam-okafor',
        url: '/team/sam-okafor',
        data: { member: { name: 'Sam Okafor', image: 'https://images.example.com/sam.jpg' } },
      },
    ];
    const render = rendererOf(
      { page: { post: { member: 'ian-wieds' } }, who: 'ian-wieds' },
      { getCollection: (name) => (name === 'team' ? team : []), site: { url: 'https://somiibo.com' } }
    );

    assert.strictEqual(await render('{% omega_member "ian-wieds" %}'), 'Ian Wieds');
    assert.strictEqual(await render('{% omega_member "ian-wieds", "url" %}'), 'https://somiibo.com/team/ian-wieds');
    assert.strictEqual(await render('{% omega_member "ian-wieds", "path" %}'), '/team/ian-wieds');
    assert.strictEqual(await render('{% omega_member "ian-wieds", "image" %}'), '/assets/images/team/ian-wieds/profile.jpg');
    assert.strictEqual(await render('{% omega_member "sam-okafor", "image" %}'), 'https://images.example.com/sam.jpg', 'explicit member.image beats the team-assets convention');
    assert.strictEqual(await render('{% omega_member "ian-wieds", "role" %}'), 'Founder');
    assert.strictEqual(await render('{% omega_member who %}'), 'Ian Wieds'); // variable id
    assert.strictEqual(await render('{% omega_member %}'), 'Ian Wieds'); // page.post.member default

    const imageTag = await render('{% omega_member "ian-wieds", "image-tag", class="rounded" %}');
    assert.ok(imageTag.includes('<picture>'));
    assert.ok(imageTag.includes('alt="Ian Wieds"')); // default alt from member name
    assert.ok(imageTag.includes('class="rounded"'));

    assert.strictEqual(await render('{% omega_member "ghost" %}'), '');
  });

  test('omega_post finds docs by id / custom post.id across collections', async () => {
    const render = rendererOf({ page: {} }, blogOf([
      {
        id: '/posts/2024-01-15-my-slug',
        url: '/blog/my-slug',
        data: {
          title: 'My Post',
          date: new Date('2024-01-15T12:00:00Z'),
          categories: ['Tech', 'News'],
          tags: ['a', 'b'],
          post: { id: 1732444329, author: 'rare-ivy', title: 'Custom Title' },
        },
      },
    ]));

    // A post's own title sits in post.title, and it beats data.title
    assert.strictEqual(await render('{% omega_post "1732444329" %}'), 'Custom Title'); // custom post.id, default property
    assert.strictEqual(await render('{% omega_post "my-slug", "url" %}'), 'https://somiibo.com/blog/my-slug');
    assert.strictEqual(await render('{% omega_post "my-slug", "date" %}'), '2024-01-15');
    assert.strictEqual(await render('{% omega_post "my-slug", "author" %}'), 'rare-ivy'); // post.post.author wins
    assert.strictEqual(await render('{% omega_post "my-slug", "categories" %}'), 'Tech, News');
    assert.strictEqual(await render('{% omega_post "my-slug", "tags" %}'), 'a, b');
    assert.strictEqual(await render('{% omega_post "my-slug", "image" %}'), '/assets/images/blog/post-1732444329/my-slug.jpg');

    const imageTag = await render('{% omega_post "my-slug", "image-tag" %}');
    assert.ok(imageTag.includes('alt="Custom Title"')); // post.post.title preferred for alt

    assert.strictEqual(await render('{% omega_post "ghost" %}'), '');
  });

  test('omega_post takes the post whose id is exactly the one named, before one that only contains it', async () => {
    const render = rendererOf({ page: {} }, blogOf([
      { id: '/blog/10-ideas', url: '/blog/10-ideas', data: { post: { id: 1714033627, title: 'Ten ideas' } } },
      { id: '/blog/hello-world', url: '/blog/hello-world', data: { post: { id: 11, title: 'Hello world' } } },
      { id: '/blog/hello', url: '/blog/hello', data: { post: { id: 10, title: 'Hello' } } },
    ]));

    assert.strictEqual(await render('{% omega_post "10", "image" %}'), '/assets/images/blog/post-10/hello.jpg');
    assert.strictEqual(await render('{% omega_post "hello", "path" %}'), '/blog/hello');
    assert.strictEqual(await render('{% omega_post "ideas", "path" %}'), '/blog/10-ideas', 'a part of an id finds nothing any more');
  });

  test('omega_post takes an exact id in another collection before a partial one in the posts', async () => {
    const collections = {
      posts: [{ id: '/blog/10-ideas', url: '/blog/10-ideas', data: { post: { id: 1714033627, title: 'Ten ideas' } } }],
      guides: [{ id: '/guides/start', url: '/guides/start', data: { post: { id: 10, title: 'Start here' } } }],
    };
    const render = rendererOf({ page: {} }, {
      getCollection: (name) => collections[name],
      getCollectionNames: () => Object.keys(collections),
    });

    assert.strictEqual(await render('{% omega_post "10" %}'), 'Start here');
  });

  test('omega_member takes the person whose id is exactly the one named', async () => {
    const team = ['brian', 'ian'].map((id) => ({ id: `/team/${id}`, url: `/team/${id}`, data: { member: { name: id } } }));
    const render = rendererOf({ page: {} }, { getCollection: (name) => (name === 'team' ? team : []) });

    assert.strictEqual(await render('{% omega_member "ian" %}'), 'ian');
  });

  // The contract lives in the tag, mirroring memberImagePath, so every layout
  // that renders a post's image honors it
  test('omega_post media contract: explicit post.image wins, image:false renders nothing', async () => {
    const render = rendererOf({ page: {} }, blogOf([
      {
        id: '/posts/2026-01-01-remote-hero',
        url: '/blog/remote-hero',
        data: { post: { id: 9000001, title: 'Remote', image: 'https://images.example.com/hero.jpg' } },
      },
      {
        id: '/posts/2026-01-02-no-media',
        url: '/blog/no-media',
        data: { post: { id: 9000002, title: 'Quiet', image: false } },
      },
      {
        id: '/posts/2026-01-03-conventional',
        url: '/blog/conventional',
        data: { post: { id: 9000003, title: 'Local' } },
      },
    ]));

    // Explicit image (remote URL) wins for both properties: image-tag rides
    // buildImageHtml's external branch (lazy-loaded, no local variants)
    assert.strictEqual(await render('{% omega_post "remote-hero", "image" %}'), 'https://images.example.com/hero.jpg');
    assert.ok((await render('{% omega_post "remote-hero", "image-tag" %}')).includes('data-lazy="@src https://images.example.com/hero.jpg"'));

    // image: false = deliberately no media: nothing rendered, no 404 bait
    assert.strictEqual(await render('{% omega_post "no-media", "image" %}'), '');
    assert.strictEqual(await render('{% omega_post "no-media", "image-tag" %}'), '');

    // No image key → the blog-assets convention stands
    assert.strictEqual(await render('{% omega_post "conventional", "image" %}'), '/assets/images/blog/post-9000003/conventional.jpg');
  });

  // ─── Option parsing and escaping ───
  test('omega_image: bare literal options resolve to values, so max_width=640 and webp=false work unquoted', async () => {
    const html = await rendererOf()('{% omega_image "/assets/images/hero.png", max_width=640, webp=false %}');

    // webp=false → no webp sources at all
    assert.ok(!html.includes('.webp'), 'webp sources should be suppressed');
    // max_width=640 → capped source set (no 1024px variant)
    assert.ok(html.includes('hero-640px.png'), '640px source expected');
    assert.ok(!html.includes('hero-1024px.png'), '1024px source should be capped away');
  });

  test('option parsers are unified: unresolvable unquoted values keep their literal text', async () => {
    const html = await rendererOf()('{% omega_image "/assets/img/hero.png", class=hero-img %}');
    assert.ok(html.includes('class="hero-img"'), 'unresolvable bare value should fall back to its literal text');
  });

  test('caller-supplied attribute values are escaped', async () => {
    const html = await rendererOf({ title: 'He said "hi" & left' })('{% omega_image "/assets/img/hero.png", alt=title %}');
    assert.ok(html.includes('alt="He said &quot;hi&quot; &amp; left"'), `alt should be attribute-escaped, got: ${html}`);
    assert.ok(!html.includes('alt="He said "hi"'), 'raw quote must not break out of the attribute');
  });
});
