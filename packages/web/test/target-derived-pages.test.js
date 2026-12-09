/**
 * /download and /extension populate from the config `targets` alone (#44 item
 * 26): no hand-supplied `download`/`extension` page map, no hand-written links.
 * The derivation itself is unit-pinned in @omega.js/config (site-global.test.js);
 * these are the RENDER assertions — target present vs absent, on the pages.
 */
const cheerio = require('cheerio');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');

const { buildWith, miniData } = require('./lib/build.js');

// A brand that declares both targets and opted in to desktop releases: the
// only download/extension facts in the config are inside `targets`.
const withTargets = {
  ...miniData,
  repo: { provider: 'github', owner: 'mini-org' },
  targets: {
    web: { type: 'web' },
    desktop: { type: 'desktop', releases: {} },
    extension: {
      type: 'extension',
      listings: {
        chrome: { url: 'https://chrome.example.com/mini' },
        firefox: { url: 'https://firefox.example.com/mini' },
      },
    },
  },
};

const RELEASES = 'https://github.com/mini-org/mini-releases/releases/latest';

describe('target-derived-pages', () => {
  test('#26: declared targets fill the download page: every desktop card gets its link', async () => {
    const pages = await buildWith(withTargets, {}, 'targets-download');
    const download = pages.get('/download');
    assert.ok(download, 'download page built');

    assert.strictEqual(download.split(`${RELEASES}/download/`).length - 1, 4, 'mac + windows + linux (.deb and AppImage) all point at their derived direct download');
    assert.strictEqual(cheerio.load(download)('[data-download-card][data-platform="linux"] .omega-dl-card__split [data-bs-toggle="dropdown"]').length, 1, 'Linux offers its other derived formats behind the arrow half');
    assert.ok(!download.includes('Not available yet'), 'no desktop card falls back to the empty state');

    // Mobile stays underived (MAM is parked): the notify-me form, not a link.
    assert.ok(download.includes('class="mobile-email-form"'), 'unshipped stores keep the notify form');
  });

  test('a brand that drops formats: their links go, and the card with one format left shows no arrow half', async () => {
    const pages = await buildWith({
      ...withTargets,
      targets: {
        ...withTargets.targets,
        desktop: { type: 'desktop', releases: {}, platforms: { linux: { formats: { appimage: false, snap: false } } } },
      },
    }, {}, 'targets-download-dropped');
    const $ = cheerio.load(pages.get('/download'));
    const linux = $('[data-download-card][data-platform="linux"]');

    assert.strictEqual($(`a[href="${RELEASES}/download/MiniCo-linux-appimage.AppImage"]`).length, 0, 'the AppImage link is gone');
    assert.strictEqual($('a[href^="https://snapcraft.io/"]').length, 0, 'the Snap Store link is gone');
    assert.deepStrictEqual(linux.find('a[data-download]').toArray().map((link) => $(link).attr('href')), [`${RELEASES}/download/MiniCo-linux-deb.deb`], 'Linux keeps its one format');
    assert.strictEqual(linux.find('[data-bs-toggle="dropdown"]').length, 0, 'and shows no arrow half');
  });

  test('#26: no desktop target → no download links, and nothing invented', async () => {
    const pages = await buildWith(miniData, {}, 'targets-download-absent');
    const download = pages.get('/download');

    assert.ok(!download.includes('releases/latest'), 'no releases URL without a desktop target');
    assert.strictEqual((download.match(/Not available yet/g) || []).length, 3, 'mac, windows, and linux each show the designed empty state');
    assert.ok(!download.includes('data-download="true"'), 'no download button anywhere on the page');
  });

  test('#26: extension listings fill the store buttons; unlisted browsers stay Coming soon', async () => {
    const pages = await buildWith(withTargets, {}, 'targets-extension');
    const extension = pages.get('/extension');
    assert.ok(extension, 'extension page built');

    assert.ok(extension.includes('https://chrome.example.com/mini'), 'the chrome listing renders its store link');
    assert.ok(extension.includes('https://firefox.example.com/mini'), 'the firefox listing renders its store link');
    assert.strictEqual((extension.match(/data-install="true"/g) || []).length, 2, 'only the listed stores get a button');
    assert.strictEqual((extension.match(/Coming soon/g) || []).length, 4, 'edge, opera, safari, and brave keep the designed empty state');
  });

  test('#26: no extension target → every browser card is the empty state', async () => {
    const pages = await buildWith(miniData, {}, 'targets-extension-absent');
    const extension = pages.get('/extension');

    assert.ok(!extension.includes('data-install="true"'), 'no store button without listings');
    assert.strictEqual((extension.match(/Coming soon/g) || []).length, 6, 'all six browser cards wait');
  });
});
