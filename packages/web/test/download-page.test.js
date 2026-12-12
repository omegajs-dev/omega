/**
 * /download, the #14 batch: prominent platform marks, ONE mobile notify form,
 * and an onboarding modal that speaks the current design language (tokens +
 * classy vocabulary, not Bootstrap-era alert boxes). A platform with several
 * formats shows one split button: the first format, then a menu of the rest.
 *
 * Detection itself is NOT tested here: both the download and the extension page
 * call the shared client logic (omega.utilities.getPlatform/getBrowser): the
 * pin for that is in this file's last test, on the page bundles.
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { setImmediate: settle } = require('node:timers/promises');
const cheerio = require('cheerio');
const esbuild = require('esbuild');
const { clientConfig } = require('../dist/vendor/config/index.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');

const { buildWith: sharedBuildWith, miniData } = require('./lib/build.js');
const { CORE_DIR, THEMES_DIR } = require('./lib/web-target.js');

const PAGE_MODULE = path.join(CORE_DIR, 'js', 'pages', 'download', 'index.js');

const buildWith = (siteData, overrides) => sharedBuildWith(siteData, overrides, 'download-test');

// A brand that opted into desktop releases (#124). Since #610 that is the ONLY
// download declaration there is: the curated view answers every desktop
// artifact — one for mac, TWO for linux (.deb + AppImage) — and mobile derives
// nothing while MAM is parked. Since #620 each button hands over the FILE
// (a versionless asset on the latest release), never the releases page.
const RELEASES = 'https://github.com/mini-org/mini-releases/releases/latest';
const DL = (asset) => `${RELEASES}/download/MiniCo-${asset}`;
const withDownloads = {
  ...miniData,
  repo: { provider: 'github', owner: 'mini-org' },
  targets: { web: { type: 'web' }, desktop: { type: 'desktop', releases: {} } },
};

// The visible hero masthead stays; the SECOND lead-in (the section head that
// sat right above the platform/browser cards) is the one that went (Ian QA).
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

// The page module bundled the way the page bundle takes it, with the runtime
// the boot would hand it supplied by the case instead
let bundling = null;
function pageModuleSource() {
  bundling ||= esbuild.build({
    entryPoints: [PAGE_MODULE],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'browser',
    logLevel: 'silent',
    plugins: [{
      name: 'harness-aliases',
      setup(build) {
        build.onResolve({ filter: /^__main_assets__\// }, (args) => {
          return { path: path.join(CORE_DIR, args.path.slice('__main_assets__/'.length)) };
        });
        build.onResolve({ filter: /^@omega\.js\/web\/runtime$/ }, () => {
          return { path: 'runtime', namespace: 'omega-runtime-stub' };
        });
        build.onLoad({ filter: /.*/, namespace: 'omega-runtime-stub' }, () => {
          return { contents: 'export default globalThis.omega;' };
        });
      },
    }],
  }).then((result) => result.outputFiles[0].text);

  return bundling;
}

/** An element of the built page, as much of the DOM as the page module touches */
class PageElement {
  constructor(node, wrap, $) {
    this.node = node;
    this.wrap = wrap;
    this.$node = $(node);
    this.listeners = {};
    this.style = {};
  }

  get tagName() { return this.node.name.toUpperCase(); }
  get id() { return this.getAttribute('id') || ''; }
  get href() { return this.getAttribute('href') || ''; }
  get hidden() { return this.hasAttribute('hidden'); }
  set hidden(on) { if (on) { this.setAttribute('hidden', ''); } else { this.removeAttribute('hidden'); } }
  get textContent() { return this.$node.text(); }
  set textContent(text) { this.$node.text(String(text)); }
  get innerHTML() { return this.$node.html(); }
  set innerHTML(markup) { this.$node.html(String(markup)); }

  get parentElement() {
    const parent = this.node.parent;
    return parent && parent.type === 'tag' ? this.wrap(parent) : null;
  }

  get dataset() {
    const attr = (key) => `data-${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;
    return new Proxy({}, {
      get: (_, key) => (typeof key === 'string' ? this.$node.attr(attr(key)) : undefined),
      set: (_, key, value) => { this.$node.attr(attr(key), String(value)); return true; },
      has: (_, key) => this.$node.attr(attr(key)) !== undefined,
    });
  }

  get classList() {
    const $node = this.$node;
    return {
      add: (...names) => { $node.addClass(names.join(' ')); },
      remove: (...names) => { $node.removeClass(names.join(' ')); },
      contains: (name) => $node.hasClass(name),
      toggle: (name, force) => {
        const on = force === undefined ? !$node.hasClass(name) : Boolean(force);
        $node.toggleClass(name, on);
        return on;
      },
    };
  }

  getAttribute(name) { return this.$node.attr(name) ?? null; }
  setAttribute(name, value) { this.$node.attr(name, String(value)); }
  removeAttribute(name) { this.$node.removeAttr(name); }
  hasAttribute(name) { return this.$node.attr(name) !== undefined; }
  matches(selector) { return this.$node.is(selector); }
  closest(selector) { return this.wrap(this.$node.closest(selector)[0]); }
  querySelector(selector) { return this.wrap(this.$node.find(selector)[0]); }
  querySelectorAll(selector) { return this.$node.find(selector).toArray().map(this.wrap); }
  appendChild(child) { this.$node.append(child.node); return child; }
  append(...children) { children.forEach((child) => this.appendChild(child)); }
  remove() { this.$node.remove(); }
  addEventListener(type, handler) { (this.listeners[type] ||= []).push(handler); }
  removeEventListener(type, handler) { this.listeners[type] = (this.listeners[type] || []).filter((each) => each !== handler); }
}

// The tracking-consent record the banner writes, granting every category
const CONSENTED = { analytics: true, marketing: true, region: 'opt-out', version: 1 };

// A runtime member the cases do not read (the notify form's request, say)
// answers as an inert callable, so the page's other wiring stands up quietly
const inert = () => new Proxy(function inertMember() {}, {
  get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : inert()),
  apply: () => inert(),
});
const withInert = (members) => new Proxy(members, {
  get: (target, key) => (key in target || typeof key === 'symbol' || key === 'then' ? target[key] : inert()),
});

/**
 * Run the REAL page module over the BUILT page in a vm sandbox standing in for
 * the browser (node has no DOM and web pulls in no jsdom): the GA4 pixel records
 * the click reports the real analytics module hands it, and Bootstrap's Modal
 * records the walkthroughs opened.
 *
 * @param {string} html - the built /download page
 * @param {string} platform - what the shared detector answers
 * @returns {Promise<{ $: Function, click: Function, reports: Array, opened: Array, stop: Function }>}
 */
async function standPage(html, platform) {
  const $ = cheerio.load(html);
  const wrapped = new Map();
  const wrap = (node) => {
    if (!node) {
      return null;
    }
    if (!wrapped.has(node)) {
      wrapped.set(node, new PageElement(node, wrap, $));
    }
    return wrapped.get(node);
  };

  const reports = [];
  const opened = [];
  const timers = [];
  const listen = (target) => {
    target.listeners = {};
    target.addEventListener = PageElement.prototype.addEventListener;
    target.removeEventListener = PageElement.prototype.removeEventListener;
    return target;
  };

  class Modal {
    constructor(el) { this.el = el; }
    static getOrCreateInstance(el) { return new Modal(el); }
    static getInstance(el) { return new Modal(el); }
    show() { opened.push(this.el); }
    hide() {}
  }

  const document = listen({
    readyState: 'complete',
    get body() { return wrap($('body')[0]); },
    get documentElement() { return wrap($('html')[0]); },
    getElementById: (id) => wrap($(`[id="${id}"]`)[0]),
    createElement: (tag) => wrap($(`<${tag}></${tag}>`)[0]),
    querySelector: (selector) => wrap($(selector)[0]),
    querySelectorAll: (selector) => $(selector).toArray().map(wrap),
  });
  const window = listen({
    document,
    console,
    URL,
    URLSearchParams,
    location: { href: 'http://localhost/download', origin: 'http://localhost', pathname: '/download', search: '', hash: '' },
    bootstrap: { Modal },
    // The GA4 pixel the real analytics transport hands each report to
    gtag: (command, name, params) => { if (command === 'event') { reports.push({ name, params }); } },
    omega: withInert({
      config: clientConfig({ analytics: { providers: { google: { id: 'G-TEST' } } } }),
      storage: { get: (key, fallback) => (key === 'trackingConsent' ? CONSENTED : fallback), set: () => {} },
      dom: { ready: () => Promise.resolve() },
      utilities: { getPlatform: () => platform },
    }),
    setTimeout: (fn, ms, ...args) => { const id = setTimeout(fn, ms, ...args); timers.push(id); return id; },
    clearTimeout,
    setInterval: (fn, ms, ...args) => { const id = setInterval(fn, ms, ...args); timers.push(id); return id; },
    clearInterval,
    queueMicrotask,
    module: { exports: {} },
  });
  window.window = window;

  vm.createContext(window);
  vm.runInContext(await pageModuleSource(), window, { filename: PAGE_MODULE });
  const page = window.module.exports.default || window.module.exports;
  await page({ omega: window.omega, options: {} });

  const fire = (target, event) => {
    event.currentTarget = target;
    for (const handler of [...(target.listeners[event.type] || [])]) {
      handler.call(target, event);
    }
  };
  const click = async (node) => {
    const target = wrap(node);
    const event = {
      type: 'click',
      target,
      button: 0,
      defaultPrevented: false,
      stopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.stopped = true; },
      stopImmediatePropagation() { this.stopped = true; },
    };
    const chain = [];
    for (let at = target; at; at = at.parentElement) {
      chain.push(at);
    }
    for (const at of [...chain, document, window]) {
      fire(at, event);
      if (event.stopped) {
        break;
      }
    }
    await settle();
  };

  await settle();
  return { $, click, reports, opened, stop: () => timers.forEach((id) => { clearTimeout(id); clearInterval(id); }) };
}

describe('download-page', () => {
  test('#14: platform identity is the MARK: the small neutral chip is gone', async () => {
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

  test('given a click on the Linux main half, the click report names the first format', async (t) => {
    const page = await standPage((await buildWith(withDownloads)).get('/download'), 'linux');
    t.after(page.stop);

    const main = cardOf(page.$, 'linux').find('.omega-dl-card__split a[data-download]').not('.dropdown-menu a');
    assert.strictEqual(main.length, 1, 'the Linux card has a split button main half');
    await page.click(main[0]);

    const downloads = page.reports.filter((report) => report.name === 'file_download');
    assert.strictEqual(downloads.length, 1, 'one file_download report');
    assert.strictEqual(downloads[0].params.download_name, 'Debian package');
  });

  test('given a click on a store item no walkthrough opens; on an asset item the platform\'s walkthrough opens', async (t) => {
    const html = (await buildWith(withDownloads)).get('/download');
    const itemOf = (page, href) => {
      const item = cardOf(page.$, 'linux').find(`.dropdown-menu a[href="${href}"]`);
      assert.strictEqual(item.length, 1, `the Linux menu holds ${href}`);
      return item[0];
    };

    const store = await standPage(html, 'linux');
    t.after(store.stop);
    await store.click(itemOf(store, 'https://snapcraft.io/mini'));
    assert.strictEqual(store.opened.length, 0, 'the Snap Store item opens no walkthrough');

    const asset = await standPage(html, 'linux');
    t.after(asset.stop);
    await asset.click(itemOf(asset, DL('linux-appimage.AppImage')));
    assert.strictEqual(asset.opened.length, 1, 'the AppImage item opens a walkthrough');
    const linuxSteps = asset.opened[0].querySelector('.platform-instructions[data-platform="linux"]');
    assert.strictEqual(linuxSteps && !linuxSteps.hidden, true, 'the walkthrough shows the Linux steps');
  });

  test('the hero\'s words are the detected platform card\'s main link words, translated with it', async (t) => {
    // A translated page carries the frontmatter's words in its own language
    const built = (await buildWith(withDownloads)).get('/download');
    assert.strictEqual(built.split('Download for Linux').length - 1, 1, 'the Linux main link carries the frontmatter words once');
    const page = await standPage(built.replace('Download for Linux', 'Télécharger pour Linux'), 'linux');
    t.after(page.stop);

    assert.strictEqual(page.$('#download-hero [data-hero-label]').text(), 'Télécharger pour Linux', 'the hero reads the Linux main link\'s words');
  });

  test('#14: ONE mobile notify form covers every unshipped store', async () => {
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

  test('#14: every mobile store unshipped → still exactly one form', async () => {
    const pages = await buildWith(miniData);
    const download = pages.get('/download');

    const forms = download.match(/class="mobile-email-form"/g) || [];
    assert.strictEqual(forms.length, 1, 'one form for iOS + Android together');
    assert.ok(download.includes('<strong>iOS</strong>') && download.includes('<strong>Android</strong>'), 'both pending stores are named');
  });

  test('QA: /download keeps its hero masthead and drops the second lead-in', async () => {
    const pages = await buildWith(miniData);
    const download = pages.get('/download');

    const h1s = download.match(/<h1[^>]*>/g) || [];
    assert.strictEqual(h1s.length, 1, 'exactly one h1 (SEO checklist)');
    assert.ok(!h1s[0].includes('visually-hidden'), 'the h1 is visible, not screen-reader only');
    // No reveal attribute: the download hero is the page's first
    // viewport, so its masthead rides `first_paint: true`
    // (test/first-paint-bands.test.js owns that promise); /extension below rides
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

  test('QA: /extension echoes it: hero masthead kept, second lead-in gone', async () => {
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

  test('#14: the onboarding modal wears the current design language', async () => {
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

  test('QA: the modal is instructions only: no started card, no dismiss button', async () => {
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

  test('QA: the Linux modal names the REAL deb file and instructs nothing the pipeline never builds', async () => {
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

  test('#14: OS/browser detection on BOTH pages comes from the shared client logic', () => {
    const download = fs.readFileSync(path.join(CORE_DIR, 'js', 'pages', 'download', 'index.js'), 'utf8');
    const extension = fs.readFileSync(path.join(CORE_DIR, 'js', 'pages', 'extension', 'index.js'), 'utf8');

    assert.ok(download.includes('omega.utilities.getPlatform()'), 'download reads the shared platform detector');
    assert.ok(extension.includes('omega.utilities.getBrowser()'), 'extension reads the shared browser detector');
    for (const source of [download, extension]) {
      assert.ok(!/navigator\.(userAgent|platform)/.test(source), 'no page-local ua sniffing');
    }
  });
});
