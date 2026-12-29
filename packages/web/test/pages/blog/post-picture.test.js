/**
 * The main picture of a post that names it, `post.image`: an edit of a post names one so. Its page,
 * its card and the first post of the blog's list each name the sizes the build makes of a picture,
 * so no list loads one at full size. The feed and the page's search data name it by its whole address.
 *
 * The website's engine over a site of the case's own, its built pages read once.
 */
const fs = require('node:fs');
const path = require('node:path');
const cheerio = require('cheerio');
const assert = require('node:assert/strict');
const { describe, test, before, writeTree } = require('@omega.js/web/test');
const { buildSite, BARE } = require('../../lib/build.js');

const BARE_DATA = JSON.parse(fs.readFileSync(path.join(BARE, 'site-data.json'), 'utf8'));

/** The picture a post names, without its ending, in the folder of the post's own pictures. */
const pictureOf = (id) => `/assets/images/blog/post-${id}/a-cat-3f2a9c1b`;

/** A picture on another site. */
const ELSEWHERE = 'https://pictures.test/harbour.jpg';

/** A post that names a picture, its own unless given. */
const post = (title, id, image = `${pictureOf(id)}.jpg`) => `---\nlayout: blueprint/blog/post\n\npost:\n  title: "${title}"\n  description: "A post about ${title}"\n  image: ${image}\n  id: ${id}\n  tags: []\n  categories: []\n---\n\nIts words.\n`;

/** The files a phone's screen is given: a small one and a middle one, in both formats. */
const sizesOf = (id) => ['-320px.webp', '-640px.webp', '-320px.jpg', '-640px.jpg'].map((size) => `${pictureOf(id)}${size}`);

describe('the picture a post names', () => {
  let pages;

  before(async () => {
    const dir = writeTree({
      'src/_posts/2026/guest/2026-01-14-newest.md': post('Newest', 501),
      'src/_posts/2026/guest/2026-01-10-older.md': post('Older', 502),
      'src/_posts/2026/guest/2026-01-05-elsewhere.md': post('Elsewhere', 503, ELSEWHERE),
    }, 'web-post-picture-');
    pages = await buildSite(path.join(dir, 'src'), BARE_DATA, { environment: 'production' }, 'post-picture');
  });

  for (const [named, address, id, picture] of [
    ['its page', '/blog/newest', 501, 'picture:has(.blog-post-image)'],
    ['its card', '/blog', 502, '.omega-post-card__media'],
    ['the first post of the blog\'s list', '/blog', 501, '.omega-featured-post__media'],
  ]) {
    test(`${named} names its sizes`, () => {
      const $ = cheerio.load(pages.get(address));
      const written = $(picture).find('[data-lazy]').toArray().map((element) => $(element).attr('data-lazy'));

      assert.deepStrictEqual(sizesOf(id).filter((file) => !written.some((addresses) => addresses.includes(file))), [], written.join('\n') || 'no picture at all');
    });
  }

  for (const [named, title, address, picture] of [
    ['of the website\'s own', 'Newest', '/blog/newest', `https://bare.example.com${pictureOf(501)}.jpg`],
    ['on another site', 'Elsewhere', '/blog/elsewhere', ELSEWHERE],
  ]) {
    test(`one ${named} has its whole address, once, in the JSON feed and in the page's search data`, () => {
      const item = JSON.parse(pages.get('/feeds/posts.json')).items.find((entry) => entry.title === title);
      const $ = cheerio.load(pages.get(address));
      const { image } = $('script[type="application/ld+json"]').toArray().map((block) => JSON.parse($(block).html())).find((data) => data['@type'] === 'BlogPosting');

      assert.deepStrictEqual({ feed: item.image, attached: item.attachments.map(({ url }) => url), search: image.url }, { feed: picture, attached: [picture], search: picture });
    });
  }
});
