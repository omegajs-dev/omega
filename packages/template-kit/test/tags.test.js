/**
 * tags.test.js — engine-neutral tag renderer semantics against a fake ctx.
 *
 * The ctx contract here is exactly what register-liquid.js builds from a real
 * LiquidJS context: { lookup, page, site: { config, getCollection,
 * getCollectionNames, fileExists }, options }.
 */

const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const path = require('path');
const { TAGS } = require('../src/tags/index.js');

const FIXTURES = path.join(__dirname, 'fixtures');

/**
 * Build a tag ctx over a plain scope object.
 */
function makeCtx(scope = {}, overrides = {}) {
  const lookup = (dotPath) => {
    let current = scope;
    for (const part of String(dotPath).split('.')) {
      if (current === null || current === undefined) return undefined;
      current = current[part];
    }
    return current;
  };

  return {
    lookup,
    page: scope.page || null,
    site: {
      config: overrides.siteConfig || scope.site || {},
      getCollection: overrides.getCollection || (() => []),
      getCollectionNames: overrides.getCollectionNames || (() => []),
      fileExists: overrides.fileExists || (() => false),
    },
    options: overrides.options || {},
  };
}

const INNER = () => 'INNER';

describe('tags', () => {
  test('iftruthy / iffalsy follow the Ruby truthiness table (nil/false/""/0 falsy)', () => {
    const context = makeCtx({ yes: 'x', no: '', zero: 0, off: false, n: 5 });

    assert.strictEqual(TAGS.iftruthy.render(context, 'yes', INNER), 'INNER');
    assert.strictEqual(TAGS.iftruthy.render(context, 'n', INNER), 'INNER');
    assert.strictEqual(TAGS.iftruthy.render(context, 'no', INNER), '');
    assert.strictEqual(TAGS.iftruthy.render(context, 'zero', INNER), '');
    assert.strictEqual(TAGS.iftruthy.render(context, 'off', INNER), '');
    assert.strictEqual(TAGS.iftruthy.render(context, 'missing', INNER), '');
    assert.strictEqual(TAGS.iftruthy.render(context, '"literal"', INNER), 'INNER');

    assert.strictEqual(TAGS.iffalsy.render(context, 'no', INNER), 'INNER');
    assert.strictEqual(TAGS.iffalsy.render(context, 'zero', INNER), 'INNER');
    assert.strictEqual(TAGS.iffalsy.render(context, 'missing', INNER), 'INNER');
    assert.strictEqual(TAGS.iffalsy.render(context, 'yes', INNER), '');
  });

  test('iffile gates on the injected fileExists with leading-slash normalization', () => {
    const files = new Set(['/assets/images/hero.png']);
    const context = makeCtx({}, { fileExists: (p) => files.has(p) });

    assert.strictEqual(TAGS.iffile.render(context, '"assets/images/hero.png"', INNER), 'INNER');
    assert.strictEqual(TAGS.iffile.render(context, '"/assets/images/hero.png"', INNER), 'INNER');
    assert.strictEqual(TAGS.iffile.render(context, '"/nope.png"', INNER), '');

    // Bare token: falls back to the literal when the root is undefined in context
    assert.strictEqual(TAGS.iffile.render(context, '/assets/images/hero.png', INNER), 'INNER');
  });

  test('urlmatches normalizes index.html and trailing slashes', () => {
    const context = makeCtx({ page: { url: '/about/index.html' } });
    assert.strictEqual(TAGS.urlmatches.render(context, '"/about/"'), 'active');
    assert.strictEqual(TAGS.urlmatches.render(context, '"/about"'), 'active');
    assert.strictEqual(TAGS.urlmatches.render(context, '"/about/", "current"'), 'current');
    assert.strictEqual(TAGS.urlmatches.render(context, '"/pricing"'), '');

    const root = makeCtx({ page: { url: '/' } });
    assert.strictEqual(TAGS.urlmatches.render(root, '"/"'), 'active');
  });

  test('omega_readtime: 269 wpm, min 1, page-content default, HTML stripped', () => {
    const words = (n) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');

    const short = makeCtx({ page: { content: words(100) } });
    assert.strictEqual(TAGS.omega_readtime.render(short, ''), '1');

    const long = makeCtx({ page: { content: words(600) } });
    assert.strictEqual(TAGS.omega_readtime.render(long, ''), '3'); // ceil(600/269) = 3

    const html = makeCtx({ page: { content: `<script>junk junk</script><p>${words(10)}</p>` } });
    assert.strictEqual(TAGS.omega_readtime.render(html, ''), '1');

    const fromVar = makeCtx({ description: words(300) });
    assert.strictEqual(TAGS.omega_readtime.render(fromVar, 'description'), '2');

    assert.strictEqual(TAGS.omega_readtime.render(makeCtx({}), ''), '1');
  });

  test('omega_fake_comments: words % 13', () => {
    const words = (n) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');
    const context = makeCtx({ page: { content: words(30) } });
    assert.strictEqual(TAGS.omega_fake_comments.render(context, ''), String(30 % 13));
    assert.strictEqual(TAGS.omega_fake_comments.render(makeCtx({}), ''), '0');
  });

  test('omega_external absolutizes against site.url, passes full URLs through', () => {
    const context = makeCtx({ pageref: 'pricing' }, { siteConfig: { url: 'https://somiibo.com/' } });

    assert.strictEqual(TAGS.omega_external.render(context, '"pricing"'), 'https://somiibo.com/pricing');
    assert.strictEqual(TAGS.omega_external.render(context, '"/pricing"'), 'https://somiibo.com/pricing');
    assert.strictEqual(TAGS.omega_external.render(context, 'pageref'), 'https://somiibo.com/pricing');
    assert.strictEqual(TAGS.omega_external.render(context, '"https://other.com/x"'), 'https://other.com/x');
    assert.strictEqual(TAGS.omega_external.render(context, '"//cdn.com/x"'), '//cdn.com/x');
    assert.strictEqual(TAGS.omega_external.render(makeCtx({}), ''), '');
  });

  test('omega_social builds platform URLs from page.resolved.config.socials', () => {
    const context = makeCtx({ page: { resolved: { config: { socials: { twitter: 'somiibo', tumblr: 'myblog' } } } } });

    assert.strictEqual(TAGS.omega_social.render(context, '"twitter"'), 'https://twitter.com/somiibo');
    assert.strictEqual(TAGS.omega_social.render(context, '"tumblr"'), 'https://myblog.tumblr.com');
    assert.strictEqual(TAGS.omega_social.render(context, '"github"'), ''); // no handle
    assert.strictEqual(TAGS.omega_social.render(makeCtx({ page: {} }), '"twitter"'), '');
  });

  test('omega_social reads the SSG\'s own `resolved` scope too, and the { handle, redirect } entry form (#429)', () => {
    // @omega.js/web's data cascade puts `resolved` beside `page`, not inside it
    // (its migrate rule 1 is literally `page.resolved.` → `resolved.`), so the
    // page-only lookup resolved nothing on every omega build — an empty href on
    // the footer's social row and an empty JSON-LD sameAs entry.
    const engineCtx = makeCtx({ page: { url: '/' }, resolved: { config: { socials: { twitter: 'somiibo' } } } });
    assert.strictEqual(TAGS.omega_social.render(engineCtx, '"twitter"'), 'https://twitter.com/somiibo');

    // The object form names a PROFILE with its handle; where its shortlink
    // redirects is the socials page lane's business, never sameAs's.
    const objectCtx = makeCtx({
      page: { url: '/' },
      resolved: { config: { socials: { spotify: { handle: 'somiibo', redirect: 'https://open.spotify.com/artist/1k6' } } } },
    });
    assert.strictEqual(TAGS.omega_social.render(objectCtx, '"spotify"'), 'https://open.spotify.com/user/somiibo');

    // Redirect-only (a platform with no URL pattern): nothing to derive.
    const redirectOnly = makeCtx({ page: { url: '/' }, resolved: { config: { socials: { spotify: { redirect: 'https://open.spotify.com/artist/1k6' } } } } });
    assert.strictEqual(TAGS.omega_social.render(redirectOnly, '"spotify"'), '');
  });

  test('omega_language resolves english/native names, echoes unknown codes', () => {
    const context = makeCtx({ lang: 'es' });

    assert.strictEqual(TAGS.omega_language.render(context, '"es"'), 'Spanish');
    assert.strictEqual(TAGS.omega_language.render(context, '"es", "native"'), 'español');
    assert.strictEqual(TAGS.omega_language.render(context, 'lang'), 'Spanish');
    assert.strictEqual(TAGS.omega_language.render(context, '"ZH", "native"'), '中文');
    assert.strictEqual(TAGS.omega_language.render(context, '"xx"'), 'xx');
  });

  // #858: the tag prefixes, and that is all it does. Exclusion left with
  // `translation.exclude`: the include list that replaced it is glob-matched
  // against the framework's derived exclusions and each page's own stamp, which
  // only the build's link rewriter can see.
  test('omega_translation_url prefixes languages, honors default + blog normalization', () => {
    const siteConfig = {
      translation: { default: 'en', languages: ['en', 'es', 'fr'] },
    };
    const context = makeCtx({ lang: 'es', pageUrl: '/pricing' }, { siteConfig });

    assert.strictEqual(TAGS.omega_translation_url.render(context, '"es", "/pricing"'), '/es/pricing');
    assert.strictEqual(TAGS.omega_translation_url.render(context, '"en", "/pricing"'), '/pricing');
    assert.strictEqual(TAGS.omega_translation_url.render(context, '"es", "/"'), '/es');
    assert.strictEqual(TAGS.omega_translation_url.render(context, '"de", "/pricing"'), '/pricing'); // unavailable -> default
    assert.strictEqual(TAGS.omega_translation_url.render(context, '"es", "/blog/index.html"'), '/es/blog');
    assert.strictEqual(TAGS.omega_translation_url.render(context, '"es", "/blog/page/2.html"'), '/es/blog/page/2');
    assert.strictEqual(TAGS.omega_translation_url.render(context, 'lang, pageUrl'), '/es/pricing');
    assert.strictEqual(TAGS.omega_translation_url.render(makeCtx({}), ''), '/');
  });

  test('omega_logo prefixes SVG ids uniquely per instance', () => {
    const options = { logos: { dir: path.join(FIXTURES, 'logos') } };
    const context = makeCtx({}, { options });

    const first = TAGS.omega_logo.render(context, 'acme');
    const second = TAGS.omega_logo.render(context, 'acme');

    assert.match(first, /id="acme-\d+-grad"/);
    assert.match(first, /url\(#acme-\d+-grad\)/);
    assert.match(first, /href="#acme-\d+-grad"/);
    assert.notStrictEqual(first, second); // unique prefix per render

    // missing logo -> default
    assert.ok(TAGS.omega_logo.render(context, 'ghost').includes('M320 64'));
    // no name -> empty
    assert.strictEqual(TAGS.omega_logo.render(context, ''), '');
  });

  test('omega_image builds the picture element (webp sources, max_width, webp=false, external)', () => {
    const context = makeCtx({ img: '/assets/pic.png' });

    const full = TAGS.omega_image.render(context, '"/assets/pic.png", alt="Hero", class="img-fluid"');
    assert.ok(full.startsWith('<picture>'));
    assert.ok(full.includes('data-lazy="@srcset /assets/pic-320px.webp" media="(max-width: 320px)" type="image/webp"'));
    assert.ok(full.includes('data-lazy="@srcset /assets/pic.webp" type="image/webp"'));
    assert.ok(full.includes('data-lazy="@srcset /assets/pic-1024px.png" media="(max-width: 1024px)"'));
    assert.ok(full.includes('alt="Hero"'));
    assert.ok(full.includes('class="img-fluid"'));
    assert.ok(full.includes('data-lazy="@src /assets/pic.png"'));

    const capped = TAGS.omega_image.render(context, '"/assets/pic.png", max_width="640"');
    assert.ok(capped.includes('-640px.webp" type="image/webp"'));
    assert.ok(!capped.includes('-1024px'));

    const noWebp = TAGS.omega_image.render(context, '"/assets/pic.png", webp="false"');
    assert.ok(!noWebp.includes('.webp'));

    const external = TAGS.omega_image.render(context, '"https://cdn.com/pic.png", alt="X"');
    assert.ok(external.startsWith('<img'));
    assert.ok(!external.includes('<picture>'));
    assert.ok(external.includes('loading="lazy"'));

    // variable src
    assert.ok(TAGS.omega_image.render(context, 'img').includes('data-lazy="@src /assets/pic.png"'));
    assert.strictEqual(TAGS.omega_image.render(makeCtx({}), ''), '');
  });

  test('omega_video builds video element with flag attributes and mime types', () => {
    const context = makeCtx({});

    const local = TAGS.omega_video.render(context, '"/assets/demo.mp4", autoplay="true", muted="true"');
    assert.ok(local.startsWith('<div class="lazy-loading" data-lazy-load-container>'));
    assert.ok(local.includes('autoplay\n'));
    assert.ok(local.includes('muted\n'));
    assert.ok(local.includes('controls\n')); // default on
    assert.ok(local.includes('preload="metadata"'));
    assert.ok(local.includes('type="video/mp4"'));
    assert.ok(local.includes('-640px.mp4" media="(max-width: 640px)"'));

    const noControls = TAGS.omega_video.render(context, '"/a.webm", controls="false"');
    assert.ok(!noControls.includes('controls'));
    assert.ok(noControls.includes('type="video/webm"'));

    const external = TAGS.omega_video.render(context, '"https://cdn.com/demo.mov"');
    assert.ok(external.includes('type="video/quicktime"'));
    assert.ok(external.includes('data-lazy="@src https://cdn.com/demo.mov"'));
  });

  test('omega_member resolves team docs: name/url/path/image/image-tag/dynamic', () => {
    const team = [
      { id: '/team/ian-wieds', url: '/team/ian-wieds', data: { member: { name: 'Ian Wieds', role: 'Founder' } } },
      {
        id: '/team/sam-okafor',
        url: '/team/sam-okafor',
        data: { member: { name: 'Sam Okafor', image: 'https://images.example.com/sam.jpg' } },
      },
    ];
    const context = makeCtx(
      { page: { post: { member: 'ian-wieds' } }, who: 'ian-wieds' },
      { getCollection: (name) => (name === 'team' ? team : []), siteConfig: { url: 'https://somiibo.com' } }
    );

    assert.strictEqual(TAGS.omega_member.render(context, '"ian-wieds"'), 'Ian Wieds');
    assert.strictEqual(TAGS.omega_member.render(context, '"ian-wieds", "url"'), 'https://somiibo.com/team/ian-wieds');
    assert.strictEqual(TAGS.omega_member.render(context, '"ian-wieds", "path"'), '/team/ian-wieds');
    assert.strictEqual(TAGS.omega_member.render(context, '"ian-wieds", "image"'), '/assets/images/team/ian-wieds/profile.jpg');
    assert.strictEqual(TAGS.omega_member.render(context, '"sam-okafor", "image"'), 'https://images.example.com/sam.jpg', 'explicit member.image beats the team-assets convention');
    assert.strictEqual(TAGS.omega_member.render(context, '"ian-wieds", "role"'), 'Founder');
    assert.strictEqual(TAGS.omega_member.render(context, 'who'), 'Ian Wieds'); // variable id
    assert.strictEqual(TAGS.omega_member.render(context, ''), 'Ian Wieds'); // page.post.member default

    const imageTag = TAGS.omega_member.render(context, '"ian-wieds", "image-tag", class="rounded"');
    assert.ok(imageTag.includes('<picture>'));
    assert.ok(imageTag.includes('alt="Ian Wieds"')); // default alt from member name
    assert.ok(imageTag.includes('class="rounded"'));

    assert.strictEqual(TAGS.omega_member.render(context, '"ghost"'), '');
  });

  test('omega_post finds docs by id / custom post.id across collections', () => {
    const posts = [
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
    ];
    const context = makeCtx(
      { page: {} },
      {
        getCollection: (name) => (name === 'posts' ? posts : []),
        getCollectionNames: () => ['posts'],
        siteConfig: { url: 'https://somiibo.com' },
      }
    );

    // UJM posts carry the real title in post.title (Jekyll only had data.title
    // because it derives one from the filename) — post.title wins when present.
    assert.strictEqual(TAGS.omega_post.render(context, '"1732444329"'), 'Custom Title'); // custom post.id, default property
    assert.strictEqual(TAGS.omega_post.render(context, '"my-slug", "url"'), 'https://somiibo.com/blog/my-slug');
    assert.strictEqual(TAGS.omega_post.render(context, '"my-slug", "date"'), '2024-01-15');
    assert.strictEqual(TAGS.omega_post.render(context, '"my-slug", "author"'), 'rare-ivy'); // post.post.author wins
    assert.strictEqual(TAGS.omega_post.render(context, '"my-slug", "categories"'), 'Tech, News');
    assert.strictEqual(TAGS.omega_post.render(context, '"my-slug", "tags"'), 'a, b');
    assert.strictEqual(TAGS.omega_post.render(context, '"my-slug", "image"'), '/assets/images/blog/post-1732444329/my-slug.jpg');

    const imageTag = TAGS.omega_post.render(context, '"my-slug", "image-tag"');
    assert.ok(imageTag.includes('alt="Custom Title"')); // post.post.title preferred for alt

    assert.strictEqual(TAGS.omega_post.render(context, '"ghost"'), '');
  });

  test('omega_post media contract: explicit post.image wins, image:false renders nothing (cp189)', () => {
    // The classy includes honored post.image at the include level while
    // postImagePath ignored it — every omega_post image-tag consumer (newsflash
    // layouts) 404'd on remote-hero sample posts. The contract now lives in
    // the tag, mirroring memberImagePath.
    const posts = [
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
    ];
    const context = makeCtx(
      { page: {} },
      {
        getCollection: (name) => (name === 'posts' ? posts : []),
        getCollectionNames: () => ['posts'],
        siteConfig: { url: 'https://somiibo.com' },
      }
    );

    // Explicit image (remote URL) wins for both properties — image-tag rides
    // buildImageHtml's external branch (lazy-loaded, no local variants)
    assert.strictEqual(TAGS.omega_post.render(context, '"remote-hero", "image"'), 'https://images.example.com/hero.jpg');
    assert.ok(TAGS.omega_post.render(context, '"remote-hero", "image-tag"').includes('data-lazy="@src https://images.example.com/hero.jpg"'));

    // image: false = deliberately no media — nothing rendered, no 404 bait
    assert.strictEqual(TAGS.omega_post.render(context, '"no-media", "image"'), '');
    assert.strictEqual(TAGS.omega_post.render(context, '"no-media", "image-tag"'), '');

    // No image key → the blog-assets convention stands
    assert.strictEqual(TAGS.omega_post.render(context, '"conventional", "image"'), '/assets/images/blog/post-9000003/conventional.jpg');
  });

  // ─── wave-4 regressions (F13, F14, F17) ───
  test('omega_image: bare literal options resolve to values — max_width=640 and webp=false work unquoted (F13)', () => {
    const context = makeCtx({});
    const html = TAGS.omega_image.render(context, '"/assets/img/hero.png", max_width=640, webp=false');

    // webp=false → no webp sources at all
    assert.ok(!html.includes('.webp'), 'webp sources should be suppressed');
    // max_width=640 → capped source set (no 1024px variant)
    assert.ok(html.includes('hero-640px.png'), '640px source expected');
    assert.ok(!html.includes('hero-1024px.png'), '1024px source should be capped away');
  });

  test('option parsers are unified: unresolvable unquoted values keep their literal text (F14)', () => {
    const context = makeCtx({});
    const html = TAGS.omega_image.render(context, '"/assets/img/hero.png", class=hero-img');
    assert.ok(html.includes('class="hero-img"'), 'unresolvable bare value should fall back to its literal text');
  });

  test('caller-supplied attribute values are escaped (F17)', () => {
    const context = makeCtx({ title: 'He said "hi" & left' });
    const html = TAGS.omega_image.render(context, '"/assets/img/hero.png", alt=title');
    assert.ok(html.includes('alt="He said &quot;hi&quot; &amp; left"'), `alt should be attribute-escaped, got: ${html}`);
    assert.ok(!html.includes('alt="He said "hi"'), 'raw quote must not break out of the attribute');
  });
});
