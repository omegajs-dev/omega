/**
 * The exit popup's social proof: the "Join 10k+ happy subscribers!" line renders
 * its face stack. Default: the four real portraits the framework SHIPS (in
 * core/images/exit-popup, bridged to /assets/images/core, never hotlinked). A
 * brand replaces them through client.exitPopup.config.avatars, and an explicit
 * empty list falls back to neutral glyph slots.
 *
 * The same popup's heading order: it mounts on every page, so a skip
 * inside it fails the heading-order rule on pages whose own content is clean.
 * And its name: a screen reader reads the popup's own title out as it opens.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const cheerio = require('cheerio');
const { describe, test } = require('@omega.js/web/test');

const { PATHS } = require('../../dist/paths.js');
const { resolveStaticDirs } = require('../../dist/static-assets.js');
const { buildWith, miniData } = require('../lib/build.js');

/** The social-proof row markup out of a rendered page. */
function socialProof(html) {
  const start = html.indexOf('<!-- Social proof');
  assert.ok(start > -1, 'the exit popup renders a social-proof block');
  const end = html.indexOf('Join 10k+', start);
  assert.ok(end > -1, 'the subscriber line is part of that block');
  return html.slice(start, html.indexOf('</div>', end));
}

/** The whole popup's markup out of a rendered page. */
function popup(html) {
  const start = html.indexOf('<div id="modal-exit-popup"');
  assert.ok(start > -1, 'the page mounts the exit popup');
  const end = html.indexOf('<script type="module"', start);
  assert.ok(end > -1, 'the popup closes before the foot\'s module bundles');
  return html.slice(start, end);
}

describe('exit-popup-social-proof', () => {
  test('the popup\'s headings step one level at a time', async () => {
    const pages = await buildWith(miniData, {}, 'exit-popup-headings');
    const levels = [...popup(pages.get('/')).matchAll(/<h([1-6])\b/g)].map((match) => Number(match[1]));

    // The popup titles itself h3 (it is a dialog inside a page that owns h1/h2),
    // and the offer box is its one subsection.
    assert.deepStrictEqual(levels, [3, 4], 'the offer title sits one level under the popup title, not two');
  });

  test('the popup is named by its own title', async () => {
    const pages = await buildWith(miniData, {}, 'exit-popup-name');
    const $ = cheerio.load(pages.get('/'));
    const label = $('#modal-exit-popup').attr('aria-labelledby');
    const named = $('[id]').filter((index, element) => $(element).attr('id') === label);

    assert.strictEqual(named.length, 1, `aria-labelledby ${label} is the id of one element on the page`);
    assert.ok(named.is('#modal-exit-popup .modal-exit-title'), 'and that element is the popup\'s title');
  });

  test('unconfigured: the four shipped portraits stand beside the subscriber line', async () => {
    const pages = await buildWith(miniData, {}, 'exit-popup-default');
    const block = socialProof(pages.get('/'));

    assert.strictEqual((block.match(/modal-exit-avatar/g) || []).length, 4, 'four faces, like the legacy row');
    assert.strictEqual((block.match(/me-n2/g) || []).length, 3, 'every slot but the last overlaps the next');
    for (const n of [1, 2, 3, 4]) {
      assert.ok(block.includes(`data-lazy="@src /assets/images/core/exit-popup/subscriber-${n}.jpg"`), `face ${n} lazy-loads the shipped photo`);
    }
    assert.strictEqual((block.match(/alt=""/g) || []).length, 4, 'decorative: the line carries the meaning');
    assert.ok(!block.includes('data-omega-fa="solid/user"'), 'real photos, not glyph slots');

    // The framework never hotlinks: every default face is a local path
    assert.ok(!/data-lazy="@src https?:/.test(block), 'no external image URL, ever');
  });

  test('the shipped portraits exist on disk and reach the built site', async () => {
    for (const n of [1, 2, 3, 4]) {
      const file = path.join(PATHS.core, 'images', 'exit-popup', `subscriber-${n}.jpg`);
      assert.ok(fs.existsSync(file), `${file} ships with the package`);
    }

    // The static channel carries core/images to the URL the include references
    const core = (await resolveStaticDirs({ brandRoot: null, assetsDir: path.join(PATHS.core, 'nope') }))
      .find((entry) => entry.dest === 'assets/images/core');
    assert.ok(core, 'core images are a static-copy entry');
    assert.strictEqual(core.src, path.join(PATHS.core, 'images'));
  });

  test('an explicit empty list falls back to neutral glyph slots', async () => {
    const pages = await buildWith(
      {
        ...miniData,
        client: { ...miniData.client, exitPopup: { config: { avatars: [] } } },
      },
      {},
      'exit-popup-neutral',
    );
    const block = socialProof(pages.get('/'));

    assert.strictEqual((block.match(/modal-exit-avatar/g) || []).length, 4, 'the row keeps its four slots');
    assert.ok(!block.includes('<img'), 'opting out of faces means no image');
    assert.ok(block.includes('data-omega-fa="solid/user"'), 'a neutral glyph fills the empty slot');
  });

  test('configured: the brand faces render lazily, decorative', async () => {
    const pages = await buildWith(
      {
        ...miniData,
        client: {
          ...miniData.client,
          exitPopup: { config: { avatars: ['/assets/images/a.jpg', '/assets/images/b.jpg'] } },
        },
      },
      {},
      'exit-popup-configured',
    );
    const block = socialProof(pages.get('/'));

    assert.strictEqual((block.match(/modal-exit-avatar/g) || []).length, 2, 'exactly the configured faces, no padding');
    assert.ok(block.includes('data-lazy="@src /assets/images/a.jpg"'), 'first face lazy-loads its configured source');
    assert.ok(block.includes('data-lazy="@src /assets/images/b.jpg"'), 'second face too');
    assert.strictEqual((block.match(/alt=""/g) || []).length, 2, 'decorative: the line carries the meaning');
    assert.ok(!block.includes('data-omega-fa="solid/user"'), 'configured faces replace the neutral glyphs');
  });
});
