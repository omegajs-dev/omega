/**
 * /download: prominent platform marks, ONE mobile notify form,
 * and an onboarding modal that speaks the current design language (tokens +
 * classy vocabulary, not Bootstrap-era alert boxes). A platform with several
 * formats shows one split button: the first format, then a menu of the rest.
 *
 * Detection itself is NOT tested here: both the download and the extension page
 * call the shared client logic (omega.utilities.getPlatform/getBrowser), and one
 * case below pins that on their sources. What a click does runs in a page.
 */
const fs = require('node:fs');
const path = require('node:path');
const cheerio = require('cheerio');
const assert = require('node:assert/strict');
const { describe, test, casePage, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');

const { buildWith: sharedBuildWith, miniData } = require('../../lib/build.js');
const { builtBody } = require('../../lib/built-body.js');
const { assertEmailNamedByAria } = require('../../lib/email-field.js');
const { shippedPages } = require('../../lib/shipped-page.js');
const { CORE_DIR, THEMES_DIR } = require('../../lib/web-target.js');

const shipped = shippedPages();

const PAGE_MODULE = path.join(CORE_DIR, 'js', 'pages', 'download', 'index.js');
const PIXELS = path.join(__dirname, '..', '..', 'lib', 'page', 'pixels.js');
const RECORDERS = path.join(__dirname, '..', '..', 'lib', 'page', 'recorders.js');

// Where the form of the unshipped stores sends an address
const NOTIFY = 'POST /omega/general/email';

const buildWith = (siteData, overrides) => sharedBuildWith(siteData, overrides, 'download-test');

// A brand that opted into desktop releases, the ONLY download declaration: the
// curated view answers every desktop artifact, and mobile derives nothing. Each
// button hands over the FILE (a versionless asset on the latest release), never
// the releases page.
const RELEASES = 'https://github.com/mini-org/mini-releases/releases/latest';
const DL = (asset) => `${RELEASES}/download/MiniCo-${asset}`;
const APPIMAGE = DL('linux-appimage.AppImage');
const SNAP = 'https://snapcraft.io/mini';
const withDownloads = {
  ...miniData,
  repo: { provider: 'github', owner: 'mini-org' },
  targets: { web: { type: 'web' }, desktop: { type: 'desktop', releases: {} } },
};

// The hero masthead is the page's ONE lead-in: no section head sits right above the
// platform/browser cards.
const sectionOf = (html, id) => {
  const start = html.indexOf(`id="${id}"`);
  assert.ok(start > -1, `#${id} section is on the page`);
  const end = html.indexOf('<section', start);
  return html.slice(start, end > -1 ? end : html.length);
};

// One platform's card on the built page
const cardOf = ($, platform) => {
  const card = $(`[data-download-card][data-platform="${platform}"]`);
  assert.strictEqual(card.length, 1, `the ${platform} card is on the page`);
  return card;
};

// The arrow half: the framework's dropdown toggle, inside the card's split button
const arrowsOf = (card) => card.find('.omega-dl-card__split [data-bs-toggle="dropdown"]');

// A visitor on Linux, as Chrome names one: the detector reads the identity, whatever machine runs the suite
const LINUX = {
  userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  userAgentMetadata: { platform: 'Linux', platformVersion: '6.8.0', architecture: 'x86', model: '', mobile: false },
};

/**
 * The REAL page module over the BUILT page, opened by a visitor on Linux who
 * consented to being counted. Every download is a dead address, so a click on
 * one leaves the page where the case can read it.
 *
 * @param {string} html - the built /download page
 * @param {Function} [open] - the door's `casePage`, or the one over modules as a visitor is sent them
 * @returns {Promise<object>} what `casePage` hands back, with `click(href)`, `look()` and `printed()` over it
 */
async function standPage(html, open = casePage) {
  const page = await open({
    url: 'https://brand.test/download',
    html: builtBody(html),
    routes: {
      'GET /omega/health': { body: '' },
      [NOTIFY]: { json: {} },
      ...Object.fromEntries([DL('linux-deb.deb'), APPIMAGE, SNAP].map((href) => [href, { abort: true }])),
    },
  });
  await page.page.setUserAgent(LINUX);
  await page.load({ theme: path.join(THEMES_DIR, 'bootstrap', '_theme.js'), download: PAGE_MODULE, pixels: PIXELS, recorders: RECORDERS });
  await page.call(async ({ omega, download, pixels, recorders }, config) => {
    globalThis.printed = [];
    recorders.hearConsole(globalThis.printed);
    await omega.initialize(config);
    omega.storage.set('trackingConsent', { analytics: true, marketing: true, region: 'opt-out', version: 1 });
    pixels.install(['gtag']);
    // Each walkthrough Bootstrap is asked to open, as the platforms whose steps it shows
    globalThis.walkthroughs = [];
    document.addEventListener('show.bs.modal', ({ target }) => {
      globalThis.walkthroughs.push([...target.querySelectorAll('.platform-instructions')].filter(($steps) => !$steps.hidden).map(($steps) => $steps.dataset.platform));
    });
    await download.default();
  }, PAGE_CONFIG);

  return {
    ...page,
    /** Click the Linux card's link to one file. */
    click: (href) => page.call((modules, to) => { document.querySelector(`[data-download-card][data-platform="linux"] a[href="${to}"]`).click(); }, href),
    /** What the visitor was counted for, the walkthroughs opened, and the hero's words. */
    look: () => page.call(({ pixels }) => ({
      reports: pixels.told.map(([, , name, params]) => ({ name, params })),
      walkthroughs: globalThis.walkthroughs,
      hero: document.querySelector('#download-hero [data-hero-label]').textContent,
    })),
    /** Each line the page's console was given. */
    printed: () => page.call(() => globalThis.printed),
  };
}

describe('download-page', () => {
  test('platform identity is the MARK, never a small neutral chip', async () => {
    const pages = await buildWith(withDownloads);
    const download = pages.get('/download');
    assert.ok(download, 'download page built');

    const marks = download.match(/omega-dl-card__mark/g) || [];
    assert.strictEqual(marks.length, 3, 'every desktop card leads with the platform mark');
    assert.ok(!download.includes('omega-dl-card__chip'), 'the old chip variant is gone');
  });

  test('a platform with one format: its card holds one download link and no arrow half', async () => {
    const $ = cheerio.load((await buildWith(withDownloads)).get('/download'));

    for (const [platform, asset] of [['mac', 'mac-dmg.dmg'], ['windows', 'windows-nsis.exe']]) {
      const card = cardOf($, platform);
      const links = card.find('a[data-download]').toArray().map((link) => $(link).attr('href'));
      assert.deepStrictEqual(links, [DL(asset)], `${platform} hands over its one file directly`);
      assert.strictEqual(card.find('[data-bs-toggle="dropdown"]').length, 0, `${platform} has no arrow half`);
    }
  });

  test('Linux with three formats: one main link for the first, one arrow half, one menu item per other format in offer order', async () => {
    const $ = cheerio.load((await buildWith(withDownloads)).get('/download'));
    const linux = cardOf($, 'linux');

    const main = linux.find('a[data-download]').not('.dropdown-menu a');
    assert.deepStrictEqual(main.toArray().map((link) => $(link).attr('href')), [DL('linux-deb.deb')], 'one main link, the .deb');
    assert.strictEqual(main.closest('.omega-dl-card__split').length, 1, 'the main link is the split button\'s main half');
    assert.strictEqual(arrowsOf(linux).length, 1, 'one arrow half');

    const items = linux.find('.omega-dl-card__split .dropdown-menu a[data-download]');
    assert.deepStrictEqual(items.toArray().map((link) => $(link).attr('href')), [DL('linux-appimage.AppImage'), 'https://snapcraft.io/mini'], 'the other formats, in offer order');
    assert.ok(!$.html().includes(`href="${RELEASES}"`), 'no link lands on the GitHub releases page');
  });

  test('every card: the first a[data-download] is the first format\'s link, and the arrow half carries no data-download', async () => {
    const $ = cheerio.load((await buildWith(withDownloads)).get('/download'));

    for (const [platform, asset] of [['mac', 'mac-dmg.dmg'], ['windows', 'windows-nsis.exe'], ['linux', 'linux-deb.deb']]) {
      const first = cardOf($, platform).find('a[data-download]').first();
      assert.strictEqual(first.attr('href'), DL(asset), `${platform}'s first download link`);
    }

    const arrows = $('[data-download-card] [data-bs-toggle="dropdown"]');
    assert.strictEqual(arrows.length, 1, 'Linux, the one card with several formats, has the one arrow half');
    assert.strictEqual(arrows[0].name, 'button', 'the arrow half is a button');
    assert.strictEqual((arrows.attr('aria-label') || '').trim().length > 0, true, 'the arrow half has a spoken name');
    for (const attr of ['data-download', 'data-download-name', 'data-download-kind']) {
      assert.strictEqual(arrows.attr(attr), undefined, `the arrow half carries no ${attr}`);
    }
  });

  test('ONE mobile notify form covers every unshipped store', async () => {
    const pages = await buildWith(withDownloads);
    const download = pages.get('/download');

    const forms = download.match(/class="mobile-email-form"/g) || [];
    assert.strictEqual(forms.length, 1, 'exactly one notify-me form');
    assert.ok(download.includes('id="mobile-email-form"'), 'the form carries the platform-free id');
    assert.ok(!download.includes('mobile-email-form-ios'), 'the per-platform form ids are gone');
    assert.ok(download.includes('<strong>iOS</strong>'), 'the unshipped store is named on the block');
    // Mobile derives nothing while MAM is parked, so a shipped desktop
    // release never puts a store badge on the mobile band.
    assert.ok(!download.includes('omega-dl-store__badge'), 'no mobile store badge without a mobile fact');
  });

  test('the notify form\'s email input is named by its aria-label, with no label pointing at it', async () => {
    const pages = await buildWith(withDownloads);

    assertEmailNamedByAria(pages.get('/download'), '#mobile-email-form');
  });

  test('every mobile store unshipped → still exactly one form', async () => {
    const pages = await buildWith(miniData);
    const download = pages.get('/download');

    const forms = download.match(/class="mobile-email-form"/g) || [];
    assert.strictEqual(forms.length, 1, 'one form for iOS + Android together');
    assert.ok(download.includes('<strong>iOS</strong>') && download.includes('<strong>Android</strong>'), 'both pending stores are named');
  });

  test('/download keeps its hero masthead and has no second lead-in', async () => {
    const pages = await buildWith(miniData);
    const download = pages.get('/download');

    const h1s = download.match(/<h1[^>]*>/g) || [];
    assert.strictEqual(h1s.length, 1, 'exactly one h1 (SEO checklist)');
    assert.ok(!h1s[0].includes('visually-hidden'), 'the h1 is visible, not screen-reader only');
    // No reveal attribute: the download hero is the page's first
    // viewport, so its masthead rides `first_paint: true`
    // (test/performance/first-paint-bands.test.js owns that promise); /extension below rides
    // the same switch.
    assert.ok(download.includes('<span class="omega-micro d-block mb-3">Download</span>'), 'the masthead eyebrow renders');
    assert.ok(download.includes('Take MiniCo with you'), 'the hero headline renders');
    assert.ok(download.includes('omega-hero__sub'), 'the hero sub line renders');

    const platforms = sectionOf(download, 'platforms');
    assert.ok(!platforms.includes('omega-section-head'), 'no section head above the platform cards');
    assert.ok(!download.includes('Every platform,'), 'the second lead-in copy is gone');
    assert.ok(!download.includes('Pick your machine'), 'the older second lead-in stays gone');
    assert.ok(download.includes('omega-dl-card__mark'), 'the platform cards still render');
  });

  test('/extension echoes it: a hero masthead and no second lead-in', async () => {
    const pages = await buildWith(miniData);
    const extension = pages.get('/extension');

    const h1s = extension.match(/<h1[^>]*>/g) || [];
    assert.strictEqual(h1s.length, 1, 'exactly one h1 (SEO checklist)');
    assert.ok(!h1s[0].includes('visually-hidden'), 'the h1 is visible, not screen-reader only');
    // /extension's masthead is its opening band, so the eyebrow paints with
    // the document: no reveal attribute, by design, not by accident.
    assert.ok(extension.includes('<span class="omega-micro d-block mb-3">Extension</span>'), 'the masthead eyebrow renders');
    assert.ok(extension.includes('One tab away, in <em>every</em> browser'), 'the hero headline renders');
    assert.ok(extension.includes('omega-hero__sub'), 'the hero sub line renders');

    const browsers = sectionOf(extension, 'browsers');
    assert.ok(!browsers.includes('omega-section-head'), 'no section head above the browser cards');
    assert.ok(!extension.includes('Your browser is'), 'the second lead-in copy is gone');
    assert.ok(extension.includes('omega-dl-card__mark'), 'the browser cards still render');
  });

  test('the onboarding modal wears the current design language', async () => {
    const pages = await buildWith(withDownloads);
    const download = pages.get('/download');

    assert.ok(download.includes('modal-content omega-dl-modal'), 'the modal is a classy surface');
    assert.ok(download.includes('omega-dl-modal__pane'), 'the command panes are designed surfaces');
    assert.ok(download.includes('omega-dl-modal__cmd'), 'the command inputs are token-painted');
    assert.ok(download.includes('omega-dl-modal__help'), 'the help note replaced alert-info');

    for (const legacy of ['alert alert-success', 'alert alert-info', 'bg-body-tertiary', 'bg-white border border-primary', 'bg-dark text-light']) {
      assert.ok(!download.includes(legacy), `Bootstrap-era chrome gone: ${legacy}`);
    }
  });

  test('the modal is instructions only: no started card, no dismiss button', async () => {
    const pages = await buildWith(withDownloads);
    const download = pages.get('/download');

    assert.ok(!download.includes('omega-dl-modal__started'), 'the download-started card is gone');
    assert.ok(!download.includes('Your download should begin automatically'), 'its copy went with it');
    assert.ok(!download.includes('modal-footer'), 'the footer holding "Got it!" is gone');
    assert.ok(!download.includes('Got it!'), 'the redundant dismiss button is gone');
    assert.ok(download.includes('data-bs-dismiss="modal"'), 'the header close button still dismisses');

    const scss = fs.readFileSync(
      path.join(THEMES_DIR, 'classy', 'css', 'marketing', '_downloads.scss'), 'utf8',
    );
    assert.ok(!scss.includes('.omega-dl-modal__started'), 'the dead rule went with the markup');
    const help = scss.match(/\.omega-dl-modal__help \{[^}]*\}/)[0];
    assert.ok(!help.includes('display: flex'), 'the help note sets as prose, not as gapped flex items');
  });

  test('the Linux modal names the REAL deb file and instructs nothing the pipeline never builds', async () => {
    const pages = await buildWith(withDownloads);
    const download = pages.get('/download');

    // The install command is the basename of the SAME derived URL the Debian
    // button links, so the file the user downloaded is the file the
    // command installs: a rename lands in both or in neither.
    assert.ok(download.includes('value="sudo dpkg -i MiniCo-linux-deb.deb"'), 'the dpkg step names the derived asset');
    assert.ok(!download.includes('_amd64.deb'), 'the hand-spelled legacy filename is gone');

    // deb + AppImage are the only linux artifacts there have ever been.
    assert.ok(!download.includes('sudo rpm -i'), 'no rpm instruction: no rpm artifact exists');
    assert.ok(!download.includes('Fedora/RHEL'), 'its label went with it');
  });

  test('the snap item is a store link with data-download-kind="store", inside the Linux card', async () => {
    const $ = cheerio.load((await buildWith(withDownloads)).get('/download'));

    const snaps = $('a[href^="https://snapcraft.io/"]');
    assert.deepStrictEqual(snaps.toArray().map((link) => $(link).attr('href')), ['https://snapcraft.io/mini'], 'one Snap Store link on the page');
    assert.strictEqual(snaps.closest('[data-download-card]').attr('data-platform'), 'linux', 'it sits on the Linux card');
    assert.strictEqual(snaps.attr('data-download-kind'), 'store');
  });

  test('OS/browser detection on BOTH pages comes from the shared client logic', () => {
    const download = fs.readFileSync(path.join(CORE_DIR, 'js', 'pages', 'download', 'index.js'), 'utf8');
    const extension = fs.readFileSync(path.join(CORE_DIR, 'js', 'pages', 'extension', 'index.js'), 'utf8');

    assert.ok(download.includes('omega.utilities.getPlatform()'), 'download reads the shared platform detector');
    assert.ok(extension.includes('omega.utilities.getBrowser()'), 'extension reads the shared browser detector');
    for (const source of [download, extension]) {
      assert.ok(!/navigator\.(userAgent|platform)/.test(source), 'no page-local ua sniffing');
    }
  });

  test('a click on the Linux main half is counted by the first format\'s own name, and opens the Linux steps', async () => {
    const { click, look } = await standPage((await buildWith(withDownloads)).get('/download'));

    await click(DL('linux-deb.deb'));

    const { reports, walkthroughs } = await look();
    assert.deepStrictEqual(reports.map(({ name, params }) => [name, params.download_name]), [['file_download', 'Debian package']], 'one file_download report, naming the first format and never the words on the button');
    assert.deepStrictEqual(walkthroughs, [['linux']], 'and the walkthrough opens on the Linux steps');
  });

  test('a click on a store item opens no walkthrough; on an asset item the platform\'s walkthrough opens', async () => {
    const { click, look } = await standPage((await buildWith(withDownloads)).get('/download'));

    await click(SNAP);
    const store = await look();
    assert.strictEqual(store.reports.length, 1, 'the Snap Store click is answered');
    assert.deepStrictEqual(store.walkthroughs, [], 'and opens no walkthrough');

    await click(APPIMAGE);
    assert.deepStrictEqual((await look()).walkthroughs, [['linux']], 'the AppImage item opens the walkthrough on the Linux steps');
  });

  test('the hero\'s words are the detected platform card\'s main link words, translated with it', async () => {
    // A translated page carries the frontmatter's words in its own language
    const built = (await buildWith(withDownloads)).get('/download');
    assert.strictEqual(built.split('Download for Linux').length - 1, 1, 'the Linux main link carries the frontmatter words once');
    const { look } = await standPage(built.replace('Download for Linux', 'Télécharger pour Linux'));

    assert.strictEqual((await look()).hero, 'Télécharger pour Linux', 'the hero reads the Linux main link\'s words');
  });

  test('the form of the unshipped stores sends the address a visitor typed, and leaves it out of the console', async (t) => {
    const { call, page, requests, printed } = await standPage((await buildWith(withDownloads)).get('/download'), shipped.casePage);

    await page.waitForSelector('#mobile-email-form[data-form-state="ready"]', { timeout: SPAWN_TIMEOUT });
    await call(() => {
      const $form = document.getElementById('mobile-email-form');
      $form.elements.email.value = 'ada@example.com';
      $form.requestSubmit();
    });
    await t.waitFor(() => assert.deepStrictEqual(requests(NOTIFY).map(({ body }) => body.email), ['ada@example.com']), { timeout: SPAWN_TIMEOUT });
    await page.waitForSelector('#mobile-email-form[data-form-state="submitted"]', { timeout: SPAWN_TIMEOUT });

    assert.deepStrictEqual((await printed()).filter((line) => line.includes('ada@example.com')), []);
  });
});
