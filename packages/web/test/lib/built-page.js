/**
 * A page of a real production build, opened in the case's own Chrome page with the
 * purged stylesheet that build wrote for it. The site holds one page of controls,
 * the same page twice more, each with a sheet of its own, and one blog post, and is
 * built once per theme and only read. A page's scripts are left out: a case loads the
 * modules it is about itself.
 */
const fs = require('node:fs');
const path = require('node:path');
const cheerio = require('cheerio');
const sharp = require('sharp');
const { casePage, mkTmp, ownEnv } = require('@omega.js/web/test');

const { buildSite } = require('../../dist/build.js');
const brandTokens = require('../../dist/vendor/devkit/brand-tokens.js');
const { buildSite: renderSite, BARE } = require('./build.js');
const { ownSite } = require('./own-site.js');
const { CLIENT_ENTRY } = require('./web-target.js');

// Every platform the share bar knows.
const PLATFORMS = ['facebook', 'twitter', 'linkedin', 'pinterest', 'reddit', 'whatsapp', 'telegram', 'email', 'copy'];

// Wide enough for the blog post's rail, and sharp enough that a thin edge is whole pixels.
const VIEWPORT = { width: 1280, height: 800, deviceScaleFactor: 4 };

// What a page with no script asks its site for.
const TYPES = { '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

const POST = `---
layout: blueprint/blog/post
post:
  id: 1001
  title: "Hello"
  description: "A post to share."
  author: jane doe
  image: false
---
The post's words.
`;

// Every outline button but the soft ones (`btn-outline-<name>-soft`), by the end of its class.
const OUTLINES = ['primary', 'secondary', 'success', 'danger', 'warning', 'info', 'light', 'dark', 'adaptive', 'adaptive-inverse'];

/** One outline button, `#outline-<name>-<place>`, and a toggle in its look that is not selected, `#toggle-<name>-<place>`, each in a padded box of its own. */
const outline = (name, place) => `
  <div class="p-3"><button type="button" class="btn btn-outline-${name}" id="outline-${name}-${place}">Outline</button></div>
  <div class="p-3"><input type="checkbox" class="btn-check" id="toggled-${name}-${place}" autocomplete="off"><label class="btn btn-outline-${name}" id="toggle-${name}-${place}" for="toggled-${name}-${place}">Toggle</label></div>`;

/** What is drawn in the brand's color, one of each, and every outline button, on the place it is named for. */
const drawn = (place) => `
  <div class="p-3"><input type="range" class="form-range" id="slider-${place}" min="0" max="100" value="50" aria-label="On the ${place}"></div>
  <p><a href="#" id="link-${place}">A plain link</a> <span class="text-primary" id="word-${place}">A word</span></p>${OUTLINES.map((name) => outline(name, place)).join('')}
  <input type="checkbox" class="form-check-input" id="box-${place}" aria-label="Checked" checked>
  <div class="form-check form-switch"><input type="checkbox" role="switch" class="form-check-input" id="switch-${place}" aria-label="On" checked></div>
  <div class="progress" id="track-${place}"><div class="progress-bar" id="bar-${place}" style="width: 50%"></div></div>`;

// Each control stands in a padded box, so what lies behind it is seen around it, and all of them clear of the nav.
const controls = (address) => `---
layout: frontend/core/base
permalink: ${address}
---
<div class="container" style="padding-block: 10rem">
  <div class="p-3"><div id="accent" style="height: 2rem; background-color: var(--omega-accent)"></div></div>
  <span id="accent-hover" style="background-color: var(--omega-accent-hover)"></span>
  <span id="raised" style="background-color: var(--omega-raised)"></span>
  <span id="tray" style="background-color: var(--omega-surface-2)"></span>
  <span id="ground"></span>
  ${drawn('page')}
  <div class="card"><div class="card-body p-3">${drawn('card')}</div></div>
  <div class="omega-ink-panel">${outline('adaptive', 'panel')}
    <div class="p-3"><input type="text" class="form-control" id="field-panel" placeholder="Jane Doe" aria-label="Name, on the panel"></div>
    <div class="p-3"><input type="text" class="form-control" id="field-panel-off" value="Jane Doe" placeholder="Jane Doe" aria-label="Name, switched off on the panel" disabled></div>
  </div>
  <p class="text-body" id="text-body">Words</p>
  <div class="bg-body-secondary p-3" id="bg-secondary"></div>
  <div class="bg-body-tertiary p-3" id="bg-tertiary"></div>
  <div class="p-3"><input type="range" class="form-range" id="slider-ten" min="10" max="20" value="15" aria-label="From ten"></div>

  <div class="p-3">
    <div class="btn-group" role="group" aria-label="View">
      <button type="button" class="btn btn-outline-adaptive" id="day">Day</button>
      <button type="button" class="btn btn-outline-adaptive active" id="week">Week</button>
      <button type="button" class="btn btn-outline-adaptive" id="month">Month</button>
    </div>
  </div>
  <div class="p-3">
    <div class="btn-group" role="group" aria-label="Kind">
      <input type="radio" class="btn-check" name="kind" id="kind-email" autocomplete="off" checked>
      <label class="btn btn-outline-adaptive" id="email" for="kind-email">Email</label>
      <input type="radio" class="btn-check" name="kind" id="kind-push" autocomplete="off">
      <label class="btn btn-outline-adaptive" id="push" for="kind-push">Push</label>
    </div>
  </div>
  <div class="p-3">
    <div class="btn-group" role="group" aria-label="Nothing selected" id="unselected">
      <button type="button" class="btn btn-outline-adaptive" id="undo">Undo</button>
      <button type="button" class="btn btn-outline-adaptive" id="redo">Redo</button>
    </div>
    <button type="button" class="btn btn-adaptive" id="send">Send</button>
    <button type="button" class="btn btn-icon" id="more" aria-label="More">+</button>
    <button type="button" class="btn" id="bare">Bare</button>
  </div>
  <div class="omega-billing-toggle" role="group" aria-label="Billing">
    <input type="radio" class="btn-check" name="cadence" id="cadence-monthly" autocomplete="off" checked>
    <label class="btn" id="monthly" for="cadence-monthly">Monthly</label>
    <input type="radio" class="btn-check" name="cadence" id="cadence-annually" autocomplete="off">
    <label class="btn" id="annually" for="cadence-annually">Annually</label>
  </div>

  <div class="bg-primary bg-opacity-10 p-3"><i class="fa-solid fa-star text-primary" id="icon-on-opacity"></i></div>
  <div class="bg-primary-soft p-3"><i class="fa-solid fa-star text-primary" id="icon-on-soft"></i></div>
  <div class="bg-primary p-3" id="solid"></div>
  <button type="button" class="btn btn-primary" id="primary">Primary</button>
  <span class="badge text-bg-primary" id="badge">New</span>

  <input type="checkbox" class="form-check-input" id="half" aria-label="Half checked">
  <input type="checkbox" class="form-check-input" id="box-empty" aria-label="Not checked">
  <input type="radio" class="form-check-input" name="plan" id="radio" aria-label="Picked" checked>
  <input type="radio" class="form-check-input" name="plan" id="radio-empty" aria-label="Not picked">
  <input type="radio" class="form-check-input" name="color" id="radio-none" aria-label="None picked yet">
  <input type="radio" class="form-check-input" name="color" id="radio-none-either" aria-label="Nor this one">
  <div class="form-check form-switch"><input type="checkbox" role="switch" class="form-check-input" id="switch-off" aria-label="Off"></div>
  <ul class="list-group">
    <li class="list-group-item active" id="listed">Active</li>
    <li class="list-group-item">Other</li>
  </ul>

  <div class="p-3"><input type="text" class="form-control" id="field" placeholder="Jane Doe" aria-label="Name"></div>
  <div class="p-3">
    <div class="input-group">
      <span class="input-group-text" id="beside">https://</span>
      <input type="text" class="form-control" placeholder="example.com" aria-label="Website">
    </div>
  </div>
  <div class="omega-search"><input type="search" id="search" placeholder="Search" aria-label="Search"></div>
  <div class="omega-blog-search"><input type="search" class="omega-blog-search__input" id="search-blog" placeholder="Search posts" aria-label="Search posts"></div>
</div>
`;

// The page of controls again, with a sheet of its own that reads the theme's variables, as the pricing page's
// does in newsflash and neobrutalism. Its one rule paints nothing, so the page looks as it does without.
const WITH_SHEET = '/controls-with-sheet';

// And with a sheet that loads Bootstrap's rules by itself, so they stand a second time, after the theme.
const WITH_RULES = '/controls-with-rules';

const OWN_SHEETS = {
  [WITH_SHEET]: "@use 'config' as *;\n#ground { border-radius: $border-radius; }\n",
  [WITH_RULES]: "@use 'config' as *;\n@use '../bootstrap/rules';\n",
};

const sites = new Map();
const recolored = new Map();

/**
 * The answer of `make` for a key, made once in this process.
 * @param {Map<string, *>} made - the answers so far
 * @param {string} key
 * @param {Function} make
 * @returns {*}
 */
function once(made, key, make) {
  if (!made.has(key)) made.set(key, make());
  return made.get(key);
}

/** Build the site as `omega build` does: production, its stylesheet purged. */
async function build(theme) {
  const consumerDir = ownSite(BARE);
  for (const address of ['/controls', ...Object.keys(OWN_SHEETS)]) fs.writeFileSync(path.join(consumerDir, 'pages', `${address}.html`), controls(address));
  for (const [address, sheet] of Object.entries(OWN_SHEETS)) {
    const sheetDir = path.join(consumerDir, 'assets', 'css', 'pages', address);
    fs.mkdirSync(sheetDir, { recursive: true });
    fs.writeFileSync(path.join(sheetDir, 'index.scss'), sheet);
  }
  fs.mkdirSync(path.join(consumerDir, '_posts'));
  fs.writeFileSync(path.join(consumerDir, '_posts', '2026-01-15-hello.md'), POST);

  const siteData = { ...JSON.parse(fs.readFileSync(path.join(BARE, 'site-data.json'), 'utf8')), theme: { id: theme } };
  const outDir = mkTmp('omega-built-page-');
  const { manifest } = await buildSite({
    env: ownEnv({ OMEGA_ENVIRONMENT: 'production' }), consumerDir, siteData, outDir, clientEntry: CLIENT_ENTRY,
  });

  return { consumerDir, siteData, outDir, manifest };
}

/**
 * The built site of a theme, never written to.
 * @param {string} [theme]
 * @returns {Promise<{consumerDir: string, siteData: object, outDir: string, manifest: object}>}
 */
const builtSite = (theme = 'classy') => once(sites, theme, () => build(theme));

/** The site's pages rendered again for a brand of this color, over the stylesheet already built: no color changes it. */
const recoloredPages = (site, color) => once(recolored, `${site.outDir} ${color}`, () => renderSite(site.consumerDir, {
  ...site.siteData, brand: { ...site.siteData.brand, color },
}, { environment: 'production', assetManifest: site.manifest }, 'built-page-color'));

/**
 * Every asset of a build that a page with no script asks for, each at its own address.
 * @param {string} outDir - the folder the build wrote
 * @returns {Object<string, Function>} routes, as `casePage` takes them
 */
function assetRoutes(outDir) {
  return Object.fromEntries(fs.readdirSync(path.join(outDir, 'assets'), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && path.extname(entry.name) in TYPES)
    .map((entry) => {
      const file = path.join(entry.parentPath, entry.name);
      const address = path.relative(outDir, file).split(path.sep).join('/');
      return [
        new URL(`/${address}`, 'https://brand.test').pathname,
        () => ({ body: fs.readFileSync(file), headers: { 'content-type': TYPES[path.extname(file)] } }),
      ];
    }));
}

/**
 * Take Google's fonts off a page: neobrutalism asks for them, and a case asks no other host.
 * @param {object} $ - the page, as cheerio loaded it
 */
function dropGoogleFonts($) {
  $('link[href^="https://fonts.googleapis.com"]').remove();
}

/**
 * The page as its visitor sees it once it has loaded, in one mode: the stylesheet
 * swapped in, the loading mark off, the mode and the motion stamped as the page's
 * scripts do it, and each part that comes in on scroll in its place.
 * @param {string} html - a built page
 * @param {string} mode - `light` or `dark`
 * @param {object} [moment] - how far it has come, all the way unless told
 * @param {boolean} [moment.hasSheet] - whether its main sheet is there; without it the page has the styles its head prints
 * @param {boolean} [moment.isIn] - whether each part that comes in is in its place, not where it starts
 * @returns {string} its styles, and no script, picture or frame
 */
function asLoaded(html, mode, { hasSheet = true, isIn = true } = {}) {
  const $ = cheerio.load(html);
  $('script, noscript, iframe, img, source').remove();
  $('link').not('[rel="stylesheet"], [as="style"]').remove();
  if (!hasSheet) $('link[as="style"]').remove();
  $('link[as="style"]').attr('rel', 'stylesheet').removeAttr('as').removeAttr('onload');
  dropGoogleFonts($);
  $('html').attr({ 'data-bs-theme': mode, 'data-omega-motion': 'true' }).removeAttr('data-page-loading');
  if (isIn) $('[data-omega-reveal]').attr('data-omega-inview', 'true');
  // A color is read where it ends up, never on the way there, and not under newsflash's paper grain, which moves each pixel by a step
  $('head').append('<style>*, *::before, *::after { transition: none !important; } body::after { content: none !important; }</style>');

  return $.html();
}

/**
 * Runs in the page: each element's word color and the color under it, every layer from the page up laid over the last.
 * With a `part`, such as `::placeholder`, the word is that part's, as strong as its own opacity leaves it.
 */
function wordAndGround(_, selectors, part) {
  const context = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
  const lay = (colors, opacity = 1) => {
    context.clearRect(0, 0, 1, 1);
    colors.forEach((color, index) => {
      context.globalAlpha = index === colors.length - 1 ? opacity : 1;
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
    });
    return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
  };

  return selectors.map((selector) => {
    const $element = document.querySelector(selector);
    const layers = [];
    for (let $layer = $element; $layer; $layer = $layer.parentElement) layers.unshift(getComputedStyle($layer).backgroundColor);
    const { color, opacity } = getComputedStyle($element, part);

    return { word: lay([...layers, color], part ? Number(opacity) : 1), ground: lay(layers) };
  });
}

/** Runs in the page: where an element starts in a picture of its parent, and its width, in CSS pixels. */
function placeInParent(_, selector) {
  const $element = document.querySelector(selector);
  const { left, width } = $element.getBoundingClientRect();
  // A picture starts on a whole pixel of the page
  const start = Math.round($element.parentElement.getBoundingClientRect().left + window.scrollX);

  return { left: left + window.scrollX - start, width };
}

/** What one element is painted in on the screen, as raw pixels. */
async function picture(page, selector) {
  const $element = await page.$(selector);
  return sharp(await $element.screenshot({ captureBeyondViewport: false })).removeAlpha();
}

/**
 * Open a page of the built site.
 * @param {string} address - `/controls`, `WITH_SHEET`, `WITH_RULES`, or the post's `/blog/hello`
 * @param {object} [options]
 * @param {string} [options.mode] - `light` or `dark`
 * @param {string} [options.theme]
 * @param {string} [options.color] - `brand.color`, none by default
 * @param {Function} [options.open] - what opens it, `casePage` or `brandPage`, which takes the rest of the options
 * @returns {Promise<object>} what `open` hands back, with the six reads below
 */
async function builtPage(address, { mode = 'light', theme, color, open = casePage, ...options } = {}) {
  const site = await builtSite(theme);
  const html = color
    ? (await recoloredPages(site, color)).get(address)
    : fs.readFileSync(path.join(site.outDir, `${address}.html`), 'utf8');

  const opened = await open({
    url: `https://brand.test${address}`,
    html: asLoaded(html, mode),
    media: { 'prefers-color-scheme': mode },
    routes: assetRoutes(site.outDir),
    ...options,
  });
  const { call, page } = opened;
  await page.setViewport(VIEWPORT);
  // The frame that lays a slider out is the one before the frame that knows its handle's place
  await call(() => new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))); }));

  return {
    ...opened,

    /** Each element's `word` and `ground` color, as computed. */
    colors: (...selectors) => call(wordAndGround, selectors),

    /** The same of each empty field's hint, its placeholder. */
    hints: (...selectors) => call(wordAndGround, selectors, '::placeholder'),

    /** Every pixel of an element's picture, three channels each. */
    pixels: async (selector) => (await picture(page, selector)).raw().toBuffer(),

    /** How far a slider says it is filled, NaN when it says nothing. */
    fill: async (selector) => parseFloat(await call((_, name) => (
      getComputedStyle(document.querySelector(name)).getPropertyValue('--omega-range-fill')
    ), selector)),

    /** The colors painted from the top of an element's box down to its foot, at each fraction of the element's width. */
    async down(selector, ...fractions) {
      const { data, info } = await (await picture(page, `:has(> ${selector})`)).raw().toBuffer({ resolveWithObject: true });
      const { left, width } = await call(placeInParent, selector);

      return fractions.map((fraction) => {
        const x = Math.floor((left + width * fraction) * VIEWPORT.deviceScaleFactor);
        const runs = [];
        for (let y = 0; y < info.height; y += 1) {
          const at = (y * info.width + x) * info.channels;
          const color = [...data.subarray(at, at + 3)];
          if (runs.at(-1)?.color.join() === color.join()) runs.at(-1).length += 1;
          else runs.push({ color, length: 1 });
        }
        // A color thinner than half a CSS pixel is a soft edge, and one a step off the color above it is a
        // shadow: neither is part of a shape. The thinnest edge is one pixel, less the row on each side that
        // Chrome blends where it draws with no graphics card.
        return runs.filter(({ length }) => length >= VIEWPORT.deviceScaleFactor / 2)
          .map(({ color }) => color)
          .filter((color, index, colors) => index === 0 || !sameColor(color, colors[index - 1]));
      });
    },

    /**
     * The two colors most of an element's middle is painted in: a button's own and its icon's. One alone is no icon to see.
     * `from` and `to` are the fractions of its width to read between.
     */
    async face(selector, { from = 0.2, to = 0.8 } = {}) {
      const image = await picture(page, selector);
      const { width, height } = await image.metadata();
      const [left, right, top] = [width * from, width * to, height * 0.2].map(Math.round);
      const data = await image.extract({ left, top, width: right - left, height: height - (2 * top) }).raw().toBuffer();

      const counts = new Map();
      for (let at = 0; at < data.length; at += 3) {
        const color = data.subarray(at, at + 3).join();
        counts.set(color, (counts.get(color) ?? 0) + 1);
      }
      const [button, icon = button] = [...counts].sort(([, a], [, b]) => b - a).map(([color]) => color.split(',').map(Number));
      return [button, icon];
    },
  };
}

/**
 * One color to the eye: what is painted can be a step off what a style computes to.
 * @param {number[]} one - red, green and blue, 0 to 255
 * @param {number[]} other
 * @returns {boolean}
 */
const sameColor = (one, other) => one.every((channel, index) => Math.abs(channel - other[index]) <= 2);

/**
 * The WCAG contrast of two painted colors.
 * @param {number[]} one - red, green and blue, 0 to 255
 * @param {number[]} other
 * @returns {number} 1 for the same color, up to 21
 */
function contrast(one, other) {
  return brandTokens.contrast(...[one, other].map(([r, g, b]) => ({ r, g, b })));
}

module.exports = {
  once, builtSite, builtPage, asLoaded, assetRoutes, dropGoogleFonts, contrast, sameColor, OUTLINES, PLATFORMS, WITH_SHEET, WITH_RULES,
};
