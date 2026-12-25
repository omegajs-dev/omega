/**
 * What omega's picture and video tags write, held to the files a real build makes:
 * `omega build` over a small site served under a base path, its built pages read once,
 * and the same build with `imagemin` off. The link check reads each site, so an address
 * no build wrote a file for is named. The pages are plain ones.
 */
const fs = require('node:fs');
const path = require('node:path');
const cheerio = require('cheerio');
const sharp = require('sharp');
const assert = require('node:assert/strict');
const { describe, test, before, runOk, verbEnv, VERB_TIMEOUT, VERB_CASE_TIMEOUT } = require('@omega.js/web/test');
const { checkDistLinks } = require('../../dist/link-resolver.js');
const { webTarget, CLI_RUN } = require('../lib/web-target.js');

const BLANK = 'data:image/gif;base64,R0lGOD';

/** A page at `/<name>` holding `markup` in its #media; `front` is more frontmatter, whole lines. */
const page = (name, markup, front = '') => `---\nlayout: frontend/core/base\npermalink: /${name}\n${front}---\n<div id="media">\n\n${markup}\n\n</div>\n`;

const PAGES = {
  'src/pages/moved.html': page('moved', `
    <img data-lazy="@src /assets/images/photo.jpg" src="${BLANK}" alt="">
    <img data-lazy="@srcset /assets/images/photo-320px.jpg 320w, /assets/images/photo.jpg 800w" src="${BLANK}" alt="">
    <div data-lazy="@bg /assets/images/photo.jpg"></div>
    <video poster="/assets/images/photo.jpg"></video>`),
  'src/pages/gone.html': page('gone', `<img data-lazy="@src /assets/images/gone.jpg" src="${BLANK}" alt="">`),
  'src/pages/unsized.html': page('unsized', `
    {% omega_image "/assets/images/flat.webp" %}
    {% omega_image "/assets/images/mark.svg" %}
    {% omega_image "/assets/images/wave.gif" %}
    {% omega_image "/assets/images/core/badge.png" %}
    {% omega_image "/assets/media/still.png" %}`),
  'src/pages/video.html': page('video', '{% omega_video "/assets/media/demo.mp4" %}'),
  'src/pages/spaced.html': page('spaced', '{% omega_image "/assets/images/our team.jpg" %}\n{% omega_image "/assets/images/our%20team.jpg" %}'),
  'src/pages/capitals.html': page('capitals', '{% omega_image "/assets/images/IMG_2.JPG" %}', 'meta:\n  image: "/assets/images/IMG_2.JPG"\n'),
  'src/pages/written.html': page('written', '<a href=/about>About</a>\n<p>Write <code>&lt;a href="/about"&gt;</code> for a link.</p>'),
};

/** The eight files a build makes of one picture, in the order its tag writes them. */
const sizesOf = (name, ending) => ['.webp', ending]
  .flatMap((format) => ['-320px', '-640px', '-1024px', ''].map((size) => `${name}${size}${format}`));

/** Every address the picture tag writes for one picture of the site under `/repo`. */
const pictureOf = (name, ending) => [
  ...sizesOf(name, ending).map((file) => `@srcset /repo/assets/images/${file}`),
  `@src /repo/assets/images/${name}${ending}`,
];

// Files a build copies as they are, so their bytes never matter
const COPIED = Object.fromEntries(['images/flat.webp', 'images/mark.svg', 'images/wave.gif', 'images/core/badge.png', 'media/still.png', 'media/demo.mp4']
  .map((name) => [`src/assets/${name}`, 'bytes']));

/**
 * Build a target of its own with the real verb and read what it wrote.
 * @param {object} files - The target's `{ relativePath: content }` files
 * @param {string} [prefix] - The base path the site is served under
 * @returns {{dist: string, read: function(string): function, addresses: function(string): string[], named: function(string): string[]}} The
 *   built folder, and of one page: its markup in cheerio, each late address and poster in its #media, in reading order, and
 *   what the link check names on it
 */
function built(files, prefix = '') {
  const dir = webTarget(files, 'omega-built-tags-');
  runOk(process.execPath, [CLI_RUN, 'build'], { cwd: dir, env: verbEnv({ OMEGA_PATH_PREFIX: prefix }), timeout: VERB_TIMEOUT });
  const dist = path.join(dir, 'dist');
  const { offenders } = checkDistLinks({ distDir: dist });
  const read = (name) => cheerio.load(fs.readFileSync(path.join(dist, `${name}.html`), 'utf8'));
  return {
    dist,
    read,
    addresses: (name) => {
      const $ = read(name);
      return $('#media').find('[data-lazy], [poster]').toArray().map((element) => $(element).attr('data-lazy') ?? $(element).attr('poster'));
    },
    named: (name) => offenders.filter((line) => line.endsWith(`(linked from ${name}.html)`)),
  };
}

describe('the picture and video tags of a built site', () => {
  let photo;
  let mounted;

  before(async () => {
    photo = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#3c3cc8' } }).jpeg().toBuffer();
    const photos = Object.fromEntries(['photo.jpg', 'our team.jpg', 'IMG_2.JPG'].map((name) => [`src/assets/images/${name}`, photo]));
    mounted = built({ ...PAGES, ...COPIED, ...photos }, '/repo');
  }, { timeout: VERB_CASE_TIMEOUT });

  test('a late picture, a late list, a late background and a poster each carry the base path once, and none is named', () => {
    assert.deepStrictEqual(mounted.addresses('moved'), [
      '@src /repo/assets/images/photo.jpg',
      '@srcset /repo/assets/images/photo-320px.jpg 320w, /repo/assets/images/photo.jpg 800w',
      '@bg /repo/assets/images/photo.jpg',
      '/repo/assets/images/photo.jpg',
    ]);
    assert.deepStrictEqual(mounted.named('moved'), []);
  });

  test('a missing late picture of a site under a base path is named by its site address', () => {
    assert.deepStrictEqual(mounted.named('gone'), ['/assets/images/gone.jpg (linked from gone.html)']);
  });

  test('a picture the build makes no sizes of gets its one address: a .webp, an .svg, a .gif, one in images/core, one outside images', () => {
    assert.deepStrictEqual(mounted.addresses('unsized'), [
      '@src /repo/assets/images/flat.webp',
      '@src /repo/assets/images/mark.svg',
      '@src /repo/assets/images/wave.gif',
      '@src /repo/assets/images/core/badge.png',
      '@src /repo/assets/media/still.png',
    ]);
    assert.deepStrictEqual(mounted.named('unsized'), []);
  });

  test('a video of the site gets its one address, since the build makes no sizes of a video', () => {
    assert.deepStrictEqual(mounted.addresses('video'), ['@src /repo/assets/media/demo.mp4']);
    assert.deepStrictEqual(mounted.named('video'), []);
  });

  test('a space in a file name is %20 in every address, written as a space or as %20, and each file is found', () => {
    const picture = pictureOf('our%20team', '.jpg');

    assert.deepStrictEqual(mounted.addresses('spaced'), [...picture, ...picture]);
    assert.deepStrictEqual(mounted.named('spaced'), []);
  });

  test('a picture with its ending in capitals ships under its own name, and each address of it on the page is a file that ships', () => {
    const shipped = fs.readdirSync(path.join(mounted.dist, 'assets', 'images')).filter((name) => /^img_2/i.test(name));
    assert.deepStrictEqual(shipped.sort(), sizesOf('IMG_2', '.JPG').sort());

    assert.deepStrictEqual(mounted.addresses('capitals'), pictureOf('IMG_2', '.JPG'));
    assert.deepStrictEqual(mounted.named('capitals'), []);
    const shared = new URL(mounted.read('capitals')('meta[property="og:image"]').attr('content'));
    assert.ok(shipped.includes(path.posix.basename(shared.pathname)), shared.href);
  });

  test('under a base path a link written with no quotes moves too, and a tag shown as code stays as it is shown', () => {
    const $ = mounted.read('written');

    assert.strictEqual($('#media a').attr('href'), '/repo/about');
    assert.strictEqual($('#media code').text(), '<a href="/about">');
    assert.deepStrictEqual(mounted.named('written'), []);
  });

  test('with imagemin off, a picture tag and a picture in markdown get the one address', { timeout: VERB_CASE_TIMEOUT }, () => {
    const site = built({
      'config/omega.json5': `{
        brand: { id: 'fixture', name: 'Fixture', url: 'https://fixture.example.com' },
        targets: { web: { type: 'web', imagemin: false } },
      }`,
      'src/pages/plain.md': page('plain', '{% omega_image "/assets/images/photo.jpg" %}\n\n![A photo](/assets/images/photo.jpg)'),
      'src/assets/images/photo.jpg': photo,
    });

    assert.deepStrictEqual(site.addresses('plain'), ['@src /assets/images/photo.jpg', '@src /assets/images/photo.jpg']);
    assert.deepStrictEqual(site.named('plain'), []);
  });
});
