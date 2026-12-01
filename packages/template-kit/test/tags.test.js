/**
 * tags.test.js — engine-neutral tag renderer semantics against a fake ctx.
 *
 * The ctx contract here is exactly what register-liquid.js builds from a real
 * LiquidJS context: { lookup, page, site: { config, getCollection,
 * getCollectionNames, fileExists }, options }.
 */

const { describe, test, expect } = require('@omega.js/devkit/test');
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

    expect(TAGS.iftruthy.render(context, 'yes', INNER)).toBe('INNER');
    expect(TAGS.iftruthy.render(context, 'n', INNER)).toBe('INNER');
    expect(TAGS.iftruthy.render(context, 'no', INNER)).toBe('');
    expect(TAGS.iftruthy.render(context, 'zero', INNER)).toBe('');
    expect(TAGS.iftruthy.render(context, 'off', INNER)).toBe('');
    expect(TAGS.iftruthy.render(context, 'missing', INNER)).toBe('');
    expect(TAGS.iftruthy.render(context, '"literal"', INNER)).toBe('INNER');

    expect(TAGS.iffalsy.render(context, 'no', INNER)).toBe('INNER');
    expect(TAGS.iffalsy.render(context, 'zero', INNER)).toBe('INNER');
    expect(TAGS.iffalsy.render(context, 'missing', INNER)).toBe('INNER');
    expect(TAGS.iffalsy.render(context, 'yes', INNER)).toBe('');
  });

  test('iffile gates on the injected fileExists with leading-slash normalization', () => {
    const files = new Set(['/assets/images/hero.png']);
    const context = makeCtx({}, { fileExists: (p) => files.has(p) });

    expect(TAGS.iffile.render(context, '"assets/images/hero.png"', INNER)).toBe('INNER');
    expect(TAGS.iffile.render(context, '"/assets/images/hero.png"', INNER)).toBe('INNER');
    expect(TAGS.iffile.render(context, '"/nope.png"', INNER)).toBe('');

    // Bare token: falls back to the literal when the root is undefined in context
    expect(TAGS.iffile.render(context, '/assets/images/hero.png', INNER)).toBe('INNER');
  });

  test('urlmatches normalizes index.html and trailing slashes', () => {
    const context = makeCtx({ page: { url: '/about/index.html' } });
    expect(TAGS.urlmatches.render(context, '"/about/"')).toBe('active');
    expect(TAGS.urlmatches.render(context, '"/about"')).toBe('active');
    expect(TAGS.urlmatches.render(context, '"/about/", "current"')).toBe('current');
    expect(TAGS.urlmatches.render(context, '"/pricing"')).toBe('');

    const root = makeCtx({ page: { url: '/' } });
    expect(TAGS.urlmatches.render(root, '"/"')).toBe('active');
  });

  test('omega_readtime: 269 wpm, min 1, page-content default, HTML stripped', () => {
    const words = (n) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');

    const short = makeCtx({ page: { content: words(100) } });
    expect(TAGS.omega_readtime.render(short, '')).toBe('1');

    const long = makeCtx({ page: { content: words(600) } });
    expect(TAGS.omega_readtime.render(long, '')).toBe('3'); // ceil(600/269) = 3

    const html = makeCtx({ page: { content: `<script>junk junk</script><p>${words(10)}</p>` } });
    expect(TAGS.omega_readtime.render(html, '')).toBe('1');

    const fromVar = makeCtx({ description: words(300) });
    expect(TAGS.omega_readtime.render(fromVar, 'description')).toBe('2');

    expect(TAGS.omega_readtime.render(makeCtx({}), '')).toBe('1');
  });

  test('omega_fake_comments: words % 13', () => {
    const words = (n) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');
    const context = makeCtx({ page: { content: words(30) } });
    expect(TAGS.omega_fake_comments.render(context, '')).toBe(String(30 % 13));
    expect(TAGS.omega_fake_comments.render(makeCtx({}), '')).toBe('0');
  });

  test('omega_external absolutizes against site.url, passes full URLs through', () => {
    const context = makeCtx({ pageref: 'pricing' }, { siteConfig: { url: 'https://somiibo.com/' } });

    expect(TAGS.omega_external.render(context, '"pricing"')).toBe('https://somiibo.com/pricing');
    expect(TAGS.omega_external.render(context, '"/pricing"')).toBe('https://somiibo.com/pricing');
    expect(TAGS.omega_external.render(context, 'pageref')).toBe('https://somiibo.com/pricing');
    expect(TAGS.omega_external.render(context, '"https://other.com/x"')).toBe('https://other.com/x');
    expect(TAGS.omega_external.render(context, '"//cdn.com/x"')).toBe('//cdn.com/x');
    expect(TAGS.omega_external.render(makeCtx({}), '')).toBe('');
  });

  test('omega_social builds platform URLs from page.resolved.config.socials', () => {
    const context = makeCtx({ page: { resolved: { config: { socials: { twitter: 'somiibo', tumblr: 'myblog' } } } } });

    expect(TAGS.omega_social.render(context, '"twitter"')).toBe('https://twitter.com/somiibo');
    expect(TAGS.omega_social.render(context, '"tumblr"')).toBe('https://myblog.tumblr.com');
    expect(TAGS.omega_social.render(context, '"github"')).toBe(''); // no handle
    expect(TAGS.omega_social.render(makeCtx({ page: {} }), '"twitter"')).toBe('');
  });

  test('omega_social reads the SSG\'s own `resolved` scope too, and the { handle, redirect } entry form (#429)', () => {
    // @omega.js/web's data cascade puts `resolved` beside `page`, not inside it
    // (its migrate rule 1 is literally `page.resolved.` → `resolved.`), so the
    // page-only lookup resolved nothing on every omega build — an empty href on
    // the footer's social row and an empty JSON-LD sameAs entry.
    const engineCtx = makeCtx({ page: { url: '/' }, resolved: { config: { socials: { twitter: 'somiibo' } } } });
    expect(TAGS.omega_social.render(engineCtx, '"twitter"')).toBe('https://twitter.com/somiibo');

    // The object form names a PROFILE with its handle; where its shortlink
    // redirects is the socials page lane's business, never sameAs's.
    const objectCtx = makeCtx({
      page: { url: '/' },
      resolved: { config: { socials: { spotify: { handle: 'somiibo', redirect: 'https://open.spotify.com/artist/1k6' } } } },
    });
    expect(TAGS.omega_social.render(objectCtx, '"spotify"')).toBe('https://open.spotify.com/user/somiibo');

    // Redirect-only (a platform with no URL pattern): nothing to derive.
    const redirectOnly = makeCtx({ page: { url: '/' }, resolved: { config: { socials: { spotify: { redirect: 'https://open.spotify.com/artist/1k6' } } } } });
    expect(TAGS.omega_social.render(redirectOnly, '"spotify"')).toBe('');
  });

  test('omega_language resolves english/native names, echoes unknown codes', () => {
    const context = makeCtx({ lang: 'es' });

    expect(TAGS.omega_language.render(context, '"es"')).toBe('Spanish');
    expect(TAGS.omega_language.render(context, '"es", "native"')).toBe('español');
    expect(TAGS.omega_language.render(context, 'lang')).toBe('Spanish');
    expect(TAGS.omega_language.render(context, '"ZH", "native"')).toBe('中文');
    expect(TAGS.omega_language.render(context, '"xx"')).toBe('xx');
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

    expect(TAGS.omega_translation_url.render(context, '"es", "/pricing"')).toBe('/es/pricing');
    expect(TAGS.omega_translation_url.render(context, '"en", "/pricing"')).toBe('/pricing');
    expect(TAGS.omega_translation_url.render(context, '"es", "/"')).toBe('/es');
    expect(TAGS.omega_translation_url.render(context, '"de", "/pricing"')).toBe('/pricing'); // unavailable -> default
    expect(TAGS.omega_translation_url.render(context, '"es", "/blog/index.html"')).toBe('/es/blog');
    expect(TAGS.omega_translation_url.render(context, '"es", "/blog/page/2.html"')).toBe('/es/blog/page/2');
    expect(TAGS.omega_translation_url.render(context, 'lang, pageUrl')).toBe('/es/pricing');
    expect(TAGS.omega_translation_url.render(makeCtx({}), '')).toBe('/');
  });

  test('omega_logo prefixes SVG ids uniquely per instance', () => {
    const options = { logos: { dir: path.join(FIXTURES, 'logos') } };
    const context = makeCtx({}, { options });

    const first = TAGS.omega_logo.render(context, 'acme');
    const second = TAGS.omega_logo.render(context, 'acme');

    expect(first).toMatch(/id="acme-\d+-grad"/);
    expect(first).toMatch(/url\(#acme-\d+-grad\)/);
    expect(first).toMatch(/href="#acme-\d+-grad"/);
    expect(first).not.toBe(second); // unique prefix per render

    // missing logo -> default
    expect(TAGS.omega_logo.render(context, 'ghost').includes('M320 64')).toBeTruthy();
    // no name -> empty
    expect(TAGS.omega_logo.render(context, '')).toBe('');
  });

  test('omega_image builds the picture element (webp sources, max_width, webp=false, external)', () => {
    const context = makeCtx({ img: '/assets/pic.png' });

    const full = TAGS.omega_image.render(context, '"/assets/pic.png", alt="Hero", class="img-fluid"');
    expect(full.startsWith('<picture>')).toBeTruthy();
    expect(full.includes('data-lazy="@srcset /assets/pic-320px.webp" media="(max-width: 320px)" type="image/webp"')).toBeTruthy();
    expect(full.includes('data-lazy="@srcset /assets/pic.webp" type="image/webp"')).toBeTruthy();
    expect(full.includes('data-lazy="@srcset /assets/pic-1024px.png" media="(max-width: 1024px)"')).toBeTruthy();
    expect(full.includes('alt="Hero"')).toBeTruthy();
    expect(full.includes('class="img-fluid"')).toBeTruthy();
    expect(full.includes('data-lazy="@src /assets/pic.png"')).toBeTruthy();

    const capped = TAGS.omega_image.render(context, '"/assets/pic.png", max_width="640"');
    expect(capped.includes('-640px.webp" type="image/webp"')).toBeTruthy();
    expect(!capped.includes('-1024px')).toBeTruthy();

    const noWebp = TAGS.omega_image.render(context, '"/assets/pic.png", webp="false"');
    expect(!noWebp.includes('.webp')).toBeTruthy();

    const external = TAGS.omega_image.render(context, '"https://cdn.com/pic.png", alt="X"');
    expect(external.startsWith('<img')).toBeTruthy();
    expect(!external.includes('<picture>')).toBeTruthy();
    expect(external.includes('loading="lazy"')).toBeTruthy();

    // variable src
    expect(TAGS.omega_image.render(context, 'img').includes('data-lazy="@src /assets/pic.png"')).toBeTruthy();
    expect(TAGS.omega_image.render(makeCtx({}), '')).toBe('');
  });

  test('omega_video builds video element with flag attributes and mime types', () => {
    const context = makeCtx({});

    const local = TAGS.omega_video.render(context, '"/assets/demo.mp4", autoplay="true", muted="true"');
    expect(local.startsWith('<div class="lazy-loading" data-lazy-load-container>')).toBeTruthy();
    expect(local.includes('autoplay\n')).toBeTruthy();
    expect(local.includes('muted\n')).toBeTruthy();
    expect(local.includes('controls\n')).toBeTruthy(); // default on
    expect(local.includes('preload="metadata"')).toBeTruthy();
    expect(local.includes('type="video/mp4"')).toBeTruthy();
    expect(local.includes('-640px.mp4" media="(max-width: 640px)"')).toBeTruthy();

    const noControls = TAGS.omega_video.render(context, '"/a.webm", controls="false"');
    expect(!noControls.includes('controls')).toBeTruthy();
    expect(noControls.includes('type="video/webm"')).toBeTruthy();

    const external = TAGS.omega_video.render(context, '"https://cdn.com/demo.mov"');
    expect(external.includes('type="video/quicktime"')).toBeTruthy();
    expect(external.includes('data-lazy="@src https://cdn.com/demo.mov"')).toBeTruthy();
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

    expect(TAGS.omega_member.render(context, '"ian-wieds"')).toBe('Ian Wieds');
    expect(TAGS.omega_member.render(context, '"ian-wieds", "url"')).toBe('https://somiibo.com/team/ian-wieds');
    expect(TAGS.omega_member.render(context, '"ian-wieds", "path"')).toBe('/team/ian-wieds');
    expect(TAGS.omega_member.render(context, '"ian-wieds", "image"')).toBe('/assets/images/team/ian-wieds/profile.jpg');
    expect(TAGS.omega_member.render(context, '"sam-okafor", "image"'), 'explicit member.image beats the team-assets convention').toBe('https://images.example.com/sam.jpg');
    expect(TAGS.omega_member.render(context, '"ian-wieds", "role"')).toBe('Founder');
    expect(TAGS.omega_member.render(context, 'who')).toBe('Ian Wieds'); // variable id
    expect(TAGS.omega_member.render(context, '')).toBe('Ian Wieds'); // page.post.member default

    const imageTag = TAGS.omega_member.render(context, '"ian-wieds", "image-tag", class="rounded"');
    expect(imageTag.includes('<picture>')).toBeTruthy();
    expect(imageTag.includes('alt="Ian Wieds"')).toBeTruthy(); // default alt from member name
    expect(imageTag.includes('class="rounded"')).toBeTruthy();

    expect(TAGS.omega_member.render(context, '"ghost"')).toBe('');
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
    expect(TAGS.omega_post.render(context, '"1732444329"')).toBe('Custom Title'); // custom post.id, default property
    expect(TAGS.omega_post.render(context, '"my-slug", "url"')).toBe('https://somiibo.com/blog/my-slug');
    expect(TAGS.omega_post.render(context, '"my-slug", "date"')).toBe('2024-01-15');
    expect(TAGS.omega_post.render(context, '"my-slug", "author"')).toBe('rare-ivy'); // post.post.author wins
    expect(TAGS.omega_post.render(context, '"my-slug", "categories"')).toBe('Tech, News');
    expect(TAGS.omega_post.render(context, '"my-slug", "tags"')).toBe('a, b');
    expect(TAGS.omega_post.render(context, '"my-slug", "image"')).toBe('/assets/images/blog/post-1732444329/my-slug.jpg');

    const imageTag = TAGS.omega_post.render(context, '"my-slug", "image-tag"');
    expect(imageTag.includes('alt="Custom Title"')).toBeTruthy(); // post.post.title preferred for alt

    expect(TAGS.omega_post.render(context, '"ghost"')).toBe('');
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
    expect(TAGS.omega_post.render(context, '"remote-hero", "image"')).toBe('https://images.example.com/hero.jpg');
    expect(TAGS.omega_post.render(context, '"remote-hero", "image-tag"').includes('data-lazy="@src https://images.example.com/hero.jpg"')).toBeTruthy();

    // image: false = deliberately no media — nothing rendered, no 404 bait
    expect(TAGS.omega_post.render(context, '"no-media", "image"')).toBe('');
    expect(TAGS.omega_post.render(context, '"no-media", "image-tag"')).toBe('');

    // No image key → the blog-assets convention stands
    expect(TAGS.omega_post.render(context, '"conventional", "image"')).toBe('/assets/images/blog/post-9000003/conventional.jpg');
  });

  // ─── wave-4 regressions (F13, F14, F17) ───
  test('omega_image: bare literal options resolve to values — max_width=640 and webp=false work unquoted (F13)', () => {
    const context = makeCtx({});
    const html = TAGS.omega_image.render(context, '"/assets/img/hero.png", max_width=640, webp=false');

    // webp=false → no webp sources at all
    expect(!html.includes('.webp'), 'webp sources should be suppressed').toBeTruthy();
    // max_width=640 → capped source set (no 1024px variant)
    expect(html.includes('hero-640px.png'), '640px source expected').toBeTruthy();
    expect(!html.includes('hero-1024px.png'), '1024px source should be capped away').toBeTruthy();
  });

  test('option parsers are unified: unresolvable unquoted values keep their literal text (F14)', () => {
    const context = makeCtx({});
    const html = TAGS.omega_image.render(context, '"/assets/img/hero.png", class=hero-img');
    expect(html.includes('class="hero-img"'), 'unresolvable bare value should fall back to its literal text').toBeTruthy();
  });

  test('caller-supplied attribute values are escaped (F17)', () => {
    const context = makeCtx({ title: 'He said "hi" & left' });
    const html = TAGS.omega_image.render(context, '"/assets/img/hero.png", alt=title');
    expect(html.includes('alt="He said &quot;hi&quot; &amp; left"'), `alt should be attribute-escaped, got: ${html}`).toBeTruthy();
    expect(!html.includes('alt="He said "hi"'), 'raw quote must not break out of the attribute').toBeTruthy();
  });
});
