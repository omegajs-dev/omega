/**
 * Assets service tests — the REAL pipeline (sharp, png2icons, opentype.js)
 * against temp brand roots; nothing is faked because nothing leaves the
 * machine. Proves skip semantics, the starter logo of a brand with none, full
 * generation from a brandmark, the mtime idempotency (converged rerun = zero
 * writes), staleness regeneration, the dry-run zero-write guarantee,
 * wordmark/combomark generation from a programmatically-built font
 * (missing-only, never overwritten, none with no brand.font), the svg-to-black
 * conversion, and the `--reset-assets` force refresh that clears the cache so
 * a converged brand rebuilds anyway.
 */
const assert = require('node:assert/strict');
const { describe, test, before, after, mkTmp, writeTree, ownEnv, applyEnv, captureConsole, needs } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const opentype = require('opentype.js');

const { recordBrand } = require('@omega.js/config');

const { SERVICE_ORDER, OPERATIONS, DEFAULTS } = require('../../../src/config.js');
const { convertSvgToBlack } = require('../../../src/services/assets/lib/svg-to-black.js');
const { MRLOGO_KEYS } = require('../../../src/services/assets/lib/brandmark-api.js');
const service = require('../../../src/services/assets/index.js');
const { wordsAfter } = require('../../lib/changes.js');
const { startProjects } = require('../../lib/emulator-projects.js');
const { snapshot } = require('../../lib/tree-snapshot.js');

const BRANDMARK_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect x="10" y="10" width="80" height="80" rx="16" fill="#e63946"/></svg>';


// ─── Fixtures ────────────────────────────────────────────────────────────────

/** Stage a temp brand root; brandmark included unless disabled. */
function stageBrand({ brandmark = true } = {}) {
  const root = mkTmp('omega-assets-test-');
  fs.mkdirSync(path.join(root, 'assets', 'logo'), { recursive: true });
  if (brandmark) {
    fs.writeFileSync(path.join(root, 'assets', 'logo', 'brandmark.svg'), BRANDMARK_SVG);
  }
  return root;
}

/** The brand's resolved config: everything but `assets` is a key of its `brand`. */
function brandConfig({ assets = {}, ...brand } = {}) {
  return {
    brand: { id: 'fixture-brand', name: 'AB', url: 'https://fixture-brand.test', ...brand },
    assets: assets === false ? false : { ...structuredClone(DEFAULTS.assets), ...assets },
    targets: { web: { type: 'web' } },
  };
}

/** The whole service; `companyRoot` is the company tree the manage run hands every service. */
function runService(root, config, { options = {}, companyRoot } = {}) {
  return service.run({
    brandId: 'fixture-brand',
    brandRoot: root,
    companyRoot,
    brandConfig: config,
    brand: { id: 'fixture-brand', config, enabledTargets: ['web'], targets: [] },
    targets: [],
    operations: OPERATIONS.assets,
    options,
    serviceData: {},
  });
}

/** Every file under .omega/assets/, relative, sorted. */
function derivedFiles(root) {
  const base = path.join(root, '.omega', 'assets');
  if (!fs.existsSync(base)) {
    return [];
  }
  const walk = (dir, prefix = '') => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(path.join(dir, entry.name), `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`]);
  return walk(base).sort();
}

function mtimes(root, files) {
  return files.map((file) => fs.statSync(path.join(root, '.omega', 'assets', file)).mtimeMs);
}

/** Build a real minimal font (glyphs for A + B) and stage it under a level's root. */
function stageFont(root) {
  const box = (width) => {
    const p = new opentype.Path();
    p.moveTo(0, 0);
    p.lineTo(0, 700);
    p.lineTo(width, 700);
    p.lineTo(width, 0);
    p.close();
    return p;
  };
  const glyphs = [
    new opentype.Glyph({ name: '.notdef', unicode: 0, advanceWidth: 650, path: new opentype.Path() }),
    new opentype.Glyph({ name: 'A', unicode: 65, advanceWidth: 550, path: box(500) }),
    new opentype.Glyph({ name: 'B', unicode: 66, advanceWidth: 550, path: box(450) }),
  ];
  const font = new opentype.Font({
    familyName: 'TestFont', styleName: 'Regular', unitsPerEm: 1000, ascender: 800, descender: -200, glyphs,
  });
  fs.mkdirSync(path.join(root, 'assets', 'fonts'), { recursive: true });
  fs.writeFileSync(path.join(root, 'assets', 'fonts', 'TestFont-Regular.otf'), Buffer.from(font.toArrayBuffer()));
}

// ─── PSD templates (resolved by level + layer replacement + exports) ─────

const { readPsd, writePsdBuffer, initializeCanvas } = require('ag-psd');
const { createCanvas } = require('canvas');
const { TEMPLATE_CONFIG } = require('../../../src/services/assets/lib/assets-config.js');

initializeCanvas(createCanvas);

function filledCanvas(w, h, color) {
  const c = createCanvas(w, h);
  const ctx = c.getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, w, h);
  return c;
}

/** A fixture PSD in the template layer convention (Main/Logo/Logo + optional text layers). */
function fixturePsd(width, height, { textLayers = [] } = {}) {
  return writePsdBuffer({
    width,
    height,
    children: [
      { name: 'Background', canvas: filledCanvas(width, height, '#ffffff'), left: 0, top: 0 },
      {
        name: 'Main',
        children: [
          {
            name: 'Logo',
            children: [
              { name: 'Logo', canvas: filledCanvas(200, 200, '#00ff00'), left: 100, top: 100 },
            ],
          },
          ...(textLayers.length > 0 ? [{
            name: 'Text',
            children: textLayers.map((name, i) => ({
              name,
              canvas: filledCanvas(300, 60, '#0000ff'),
              left: 50,
              top: 400 + i * 80,
              text: { text: 'PLACEHOLDER', style: { fontSize: 48 } },
            })),
          }] : []),
        ],
      },
    ],
  });
}

/**
 * The company brand, its `company/` tree carrying the shared templates, and
 * the brand's ONE key naming it: each template resolves through the same
 * level lookup every file held at two levels does.
 */
function stageCompany(brandRoot, templates = {}) {
  const companyBrandRoot = mkTmp('omega-assets-company-');
  const templatesDir = path.join(companyBrandRoot, 'company', 'assets', 'templates');
  fs.mkdirSync(templatesDir, { recursive: true });
  for (const [name, buffer] of Object.entries(templates)) {
    fs.writeFileSync(path.join(templatesDir, `${name}.psd`), buffer);
  }

  writeBrandConfig(brandRoot, { company: { id: 'fixture-co' } });
  // The line the company brand's own run writes, nobody maintains it
  recordBrand({ id: 'fixture-co', root: companyBrandRoot, name: 'Fixture Co', url: 'https://fixture-co.test' });

  return companyBrandRoot;
}

/** The brand's authored config on disk: what the company resolver reads. */
function writeBrandConfig(brandRoot, extra = {}) {
  fs.mkdirSync(path.join(brandRoot, 'config'), { recursive: true });
  fs.writeFileSync(
    path.join(brandRoot, 'config', 'omega.json5'),
    JSON.stringify({ brand: { id: 'fixture-brand', name: 'AB', url: 'https://fixture-brand.test' }, ...extra }, null, 2),
  );
}

/** The brand's own PSDs, at the brand level of the lookup. */
function stageBrandTemplates(root, templates) {
  const templatesDir = path.join(root, 'assets', 'templates');
  fs.mkdirSync(templatesDir, { recursive: true });
  for (const [name, buffer] of Object.entries(templates)) {
    fs.writeFileSync(path.join(templatesDir, `${name}.psd`), buffer);
  }
}

/** A company template's path inside the company brand's tree. */
function companyPsdPath(companyBrandRoot, name) {
  return path.join(companyBrandRoot, 'company', 'assets', 'templates', `${name}.psd`);
}

function readBrandPsd(root, name) {
  return readPsd(fs.readFileSync(path.join(root, 'assets', 'templates', `${name}.psd`)));
}

/** One pixel of an exported PNG, as [r, g, b]. */
async function pixelAt(pngPath, x, y) {
  const raw = await require('sharp')(pngPath).extract({ left: x, top: y, width: 1, height: 1 }).removeAlpha().raw().toBuffer();
  return [...raw];
}

// ─── The starter logo ────────────────────────────────────────────────────────

const RED = '#e63946';
const RED_PAINT = [230, 57, 70];

// Two places on the step's 1024px drawing of the brandmark: the middle of the letter, and the square left of it
const MIDDLE = 512;
const BESIDE_LETTER = 150;

/** The step's own drawing of the brand's brandmark. */
const brandmarkPng = (root) => path.join(root, '.omega', 'assets', 'logo', 'brandmark', 'color-1024.png');

// ─── AI brandmark generation (MrLogo product ladder) ────────────────────────

const http = require('node:http');
const { openTtyPrompt } = require('../../lib/interactive.js');

// Tests must never see real MrLogo credentials from the shell environment
applyEnv([...MRLOGO_KEYS, 'MRLOGO_API_URL']);

const GENERATED_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="#1d3557"/></svg>';

/** A local logo API: POST /logos → mono SVG URL; GET /mono.svg → the SVG. With `refuse`, every call is a 403. */
function startLogoApi({ refuse = false } = {}) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, authorization: req.headers.authorization, body: body ? JSON.parse(body) : null });
      if (refuse) {
        res.statusCode = 403;
        res.end('refused');
      } else if (req.method === 'POST' && req.url === '/logos') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ iteration: { files: { monoSvg: { url: `http://127.0.0.1:${server.address().port}/mono.svg` } } } }));
      } else if (req.url === '/mono.svg') {
        res.end(GENERATED_SVG);
      } else {
        res.statusCode = 404;
        res.end('not found');
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, requests, url: `http://127.0.0.1:${server.address().port}/logos` }));
  });
}

// ─── Force refresh ────────────────────────────────────────────────────

const { resolveResetKinds, resetAssetsCache } = require('../../../src/services/assets/lib/reset.js');

describe('assets', () => {
  // ─── Registry / defaults pins ────────────────────────────────────────────────
  test('assets: registered after directory with the six operations in dependency order', () => {
    assert.strictEqual(SERVICE_ORDER[SERVICE_ORDER.indexOf('directory') + 1], 'assets');
    // templates before icons — icons prefers the composited icon.png it makes;
    // reconcile last, so everything this walk generated is already derived
    assert.deepStrictEqual(OPERATIONS.assets.map((o) => o.name), ['logo-gen', 'process', 'templates', 'icons', 'social-icons', 'reconcile']);
  });

  test('assets: defaults are enabled-only', () => {
    assert.deepStrictEqual(DEFAULTS.assets, { enabled: true });
  });

  // ─── Setup / skip semantics ──────────────────────────────────────────────────
  test('assets: assets.enabled = false skips the service', async () => {
    const root = stageBrand();
    const result = await runService(root, brandConfig({ assets: { enabled: false } }));
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /assets\.enabled/);
  });

  test('assets: scalar assets: false skips the service', async () => {
    const root = stageBrand();
    const result = await runService(root, brandConfig({ assets: false }));
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /assets\.enabled/);
  });

  // ─── The starter logo ────────────────────────────────────────────────────────
  for (const [what, brand, paint] of [['its brand.color', { color: RED }, RED_PAINT], ['omega\'s blue, for it names no color', {}, [37, 99, 235]]]) {
    test(`starter: a brand with no logo gets one in ${what}, the other files from it in the same run, and nobody is called`, async (t) => {
      const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('a starter logo needs no network'); });
      const root = stageBrand({ brandmark: false });

      const result = await runService(root, brandConfig(brand));

      assert.strictEqual(result.status, 'success');
      assert.strictEqual(fetch.mock.callCount(), 0);
      assert.deepStrictEqual(await pixelAt(brandmarkPng(root), BESIDE_LETTER, MIDDLE), paint);

      const drawn = fs.readFileSync(path.join(root, 'assets', 'logo', 'brandmark.svg'), 'utf8');
      assert.strictEqual(fs.readFileSync(path.join(root, '.omega', 'assets', 'logo', 'brandmark', 'color-x.svg'), 'utf8'), drawn);
      const files = derivedFiles(root);
      for (const expected of ['app/mac/icon.icns', 'app/windows/icon.ico', 'social/brandmark/color-2048.png']) {
        assert.ok(files.includes(expected), `missing ${expected}`);
      }
    });
  }

  test('starter: a second run writes neither the logo nor a file made from it', async () => {
    const root = stageBrand({ brandmark: false });
    await runService(root, brandConfig());
    const written = snapshot(root);

    const result = await runService(root, brandConfig());

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(snapshot(root), written);
  });

  test('starter: its letter comes from the brand\'s own font', async () => {
    const root = stageBrand({ brandmark: false });
    stageFont(root);

    const result = await runService(root, brandConfig({ color: RED, font: 'TestFont-Regular' }));

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(await pixelAt(brandmarkPng(root), BESIDE_LETTER, MIDDLE), RED_PAINT, 'the square is painted');
    // An A of omega's own font has its counter there, painted like the square. The test font's A is a plain box
    assert.notDeepStrictEqual(await pixelAt(brandmarkPng(root), MIDDLE, MIDDLE), RED_PAINT, 'its middle is cut out');
  });

  test('starter: a brand whose logo is an address in brand.images gets none, and the step skips', async () => {
    const root = stageBrand({ brandmark: false });
    const before = snapshot(root);

    const result = await runService(root, brandConfig({ images: { brandmark: 'https://fixture-brand.test/brandmark.png' } }));

    assert.strictEqual(result.status, 'skipped');
    assert.deepStrictEqual(snapshot(root), before);
  });

  test('starter: a dry run plans the logo and writes nothing', async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);
    const root = stageBrand({ brandmark: false });
    const before = snapshot(root);

    await runService(root, brandConfig(), { options: { dryRun: true } });

    assert.match(wordsAfter('Dry run: would ', lines).join('\n'), /starter|brandmark\.svg/);
    assert.deepStrictEqual(snapshot(root), before);
  });

  // ─── Full real generation ────────────────────────────────────────────────────
  test('assets: a brandmark generates the full derived set for real', async () => {
    const root = stageBrand();
    const result = await runService(root, brandConfig());

    assert.strictEqual(result.status, 'success');

    const files = derivedFiles(root);
    // 20 logo files (2 SVGs + 9 color + 9 black PNGs), 2 app icons,
    // 4 social icons; the favicon set is each web build's own now
    assert.strictEqual(files.length, 26);
    for (const expected of [
      'logo/brandmark/color-x.svg', 'logo/brandmark/black-x.svg',
      'logo/brandmark/color-16.png', 'logo/brandmark/color-2048.png', 'logo/brandmark/black-1024.png',
      'app/mac/icon.icns', 'app/windows/icon.ico',
      'social/brandmark/color-x.svg', 'social/brandmark/color-2048.png',
    ]) {
      assert.ok(files.includes(expected), `missing ${expected}`);
    }

    // No wordmark/combomark sources → no derived dirs for them
    assert.ok(!files.some((file) => file.startsWith('logo/wordmark/') || file.startsWith('logo/combomark/')));

    // The black variant is actually black — the source color is gone
    const blackSvg = fs.readFileSync(path.join(root, '.omega', 'assets', 'logo', 'brandmark', 'black-x.svg'), 'utf8');
    assert.ok(blackSvg.includes('fill="#000000"'));
    assert.ok(!blackSvg.includes('#e63946'));

    // The color variant is the source verbatim, and the source itself stays as the brand drew it
    const colorSvg = fs.readFileSync(path.join(root, '.omega', 'assets', 'logo', 'brandmark', 'color-x.svg'), 'utf8');
    assert.strictEqual(colorSvg, BRANDMARK_SVG);
    assert.strictEqual(fs.readFileSync(path.join(root, 'assets', 'logo', 'brandmark.svg'), 'utf8'), BRANDMARK_SVG);

    // Container formats carry their magic bytes
    const icns = fs.readFileSync(path.join(root, '.omega', 'assets', 'app', 'mac', 'icon.icns'));
    assert.strictEqual(icns.subarray(0, 4).toString('ascii'), 'icns');
  });

  // ─── Idempotency (the upgrade that replaced the --onboarding gate) ───────────
  test('assets: a converged rerun regenerates nothing', async () => {
    const root = stageBrand();
    await runService(root, brandConfig());

    const files = derivedFiles(root);
    const before = mtimes(root, files);

    const result = await runService(root, brandConfig());

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(mtimes(root, files), before);
    assert.strictEqual(result.output.process.synced, true);
    assert.strictEqual(result.output.icons.synced, true);
    assert.strictEqual(result.output.socialIcons.synced, true);
  });

  test('assets: a touched brandmark regenerates its derived files', async () => {
    const root = stageBrand();
    await runService(root, brandConfig());

    const files = derivedFiles(root);
    const before = mtimes(root, files);

    // Source newer than every derived file → everything brandmark-derived is stale
    const future = new Date(Date.now() + 10000);
    fs.utimesSync(path.join(root, 'assets', 'logo', 'brandmark.svg'), future, future);

    const result = await runService(root, brandConfig());

    assert.strictEqual(result.status, 'success');
    const after = mtimes(root, files);
    const changed = files.filter((_, index) => after[index] !== before[index]);
    // Every derived file comes from the brandmark, so every one regenerates
    assert.deepStrictEqual(changed, files);
  });

  // ─── Dry run ─────────────────────────────────────────────────────────────────
  test('assets: dry run on a fresh brand writes nothing and reports the plan', async () => {
    const root = stageBrand();
    const result = await runService(root, brandConfig(), { options: { dryRun: true } });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(derivedFiles(root), []);
    assert.strictEqual(result.output.process.planned, 20);
    assert.strictEqual(result.output.icons.planned, 2);
    assert.strictEqual(result.output.socialIcons.planned, 4);
  });

  // ─── logo-gen ────────────────────────────────────────────────────────────────
  test('assets: no brand.font → wordmark/combomark noted, everything else proceeds', async () => {
    const root = stageBrand();
    const result = await runService(root, brandConfig());

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(result.output.logos, { skipped: 'no brand.font' });
    assert.ok(!fs.existsSync(path.join(root, 'assets', 'logo', 'wordmark.svg')));
  });

  test('assets: brand.font + a real font file generates wordmark and combomark', async () => {
    const root = stageBrand();
    stageFont(root);

    const result = await runService(root, brandConfig({ font: 'TestFont-Regular' }));

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(result.output.logos.generated, ['wordmark', 'combomark']);

    const wordmark = fs.readFileSync(path.join(root, 'assets', 'logo', 'wordmark.svg'), 'utf8');
    assert.match(wordmark, /<path d="M/); // text as path outlines
    const combomark = fs.readFileSync(path.join(root, 'assets', 'logo', 'combomark.svg'), 'utf8');
    assert.ok(combomark.includes('<rect')); // the embedded brandmark content
    assert.match(combomark, /<path d="M/);

    // …and process derived their variant sets too
    const files = derivedFiles(root);
    assert.ok(files.includes('logo/wordmark/color-x.svg'));
    assert.ok(files.includes('logo/combomark/black-2048.png'));
  });

  test('assets: existing wordmark/combomark are never regenerated (missing-only)', async () => {
    const root = stageBrand();
    stageFont(root);
    await runService(root, brandConfig({ font: 'TestFont-Regular' }));

    const wordmarkPath = path.join(root, 'assets', 'logo', 'wordmark.svg');
    const before = fs.statSync(wordmarkPath).mtimeMs;

    // Even a newer brandmark must not clobber a (possibly hand-tuned) wordmark
    const future = new Date(Date.now() + 10000);
    fs.utimesSync(path.join(root, 'assets', 'logo', 'brandmark.svg'), future, future);

    const result = await runService(root, brandConfig({ font: 'TestFont-Regular' }));

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(result.output.logos.synced, true);
    assert.strictEqual(fs.statSync(wordmarkPath).mtimeMs, before);
  });

  test('assets: a configured font that cannot be found is an error', async () => {
    const root = stageBrand();
    const result = await runService(root, brandConfig({ font: 'Missing-Font' }));

    assert.strictEqual(result.status, 'error');
    assert.match(result.error, /font "Missing-Font" not found/);
  });

  test('assets: brand.font held only by the company tree generates the wordmark from it', async () => {
    const root = stageBrand();
    stageFont(path.join(stageCompany(root), 'company'));

    const result = await runService(root, brandConfig({ font: 'TestFont-Regular' }));

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(result.output.logos.generated, ['wordmark', 'combomark']);
    assert.match(fs.readFileSync(path.join(root, 'assets', 'logo', 'wordmark.svg'), 'utf8'), /<path d="M/);
  });

  test('assets: the brand\'s own font of the same name wins over the company\'s', async () => {
    const root = stageBrand();
    // An unreadable company font: parsing it would fail the step
    const companyFonts = path.join(stageCompany(root), 'company', 'assets', 'fonts');
    fs.mkdirSync(companyFonts, { recursive: true });
    fs.writeFileSync(path.join(companyFonts, 'TestFont-Regular.otf'), 'not a font');
    stageFont(root);

    const result = await runService(root, brandConfig({ font: 'TestFont-Regular' }));

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(result.output.logos.generated, ['wordmark', 'combomark']);
  });

  test('assets: dry run reports the planned wordmark/combomark without a font file', async () => {
    // The plan is reported before font resolution — dry run needs no font
    const root = stageBrand();
    const result = await runService(root, brandConfig({ font: 'Missing-Font' }), { options: { dryRun: true } });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(result.output.logos.planned, ['wordmark', 'combomark']);
    assert.ok(!fs.existsSync(path.join(root, 'assets', 'logo', 'wordmark.svg')));
  });

  // ─── svg-to-black ────────────────────────────────────────────────────────────
  test('svg-to-black: fills, strokes, style values, and defs all go black', () => {
    const svg = [
      '<svg xmlns="http://www.w3.org/2000/svg">',
      '<defs><linearGradient id="g"><stop stop-color="#ff0000"/></linearGradient></defs>',
      '<rect fill="url(#g)" stroke="#00ff00"/>',
      '<circle style="fill:rgb(1,2,3);stroke:blue"/>',
      '<path fill="none" stroke="none"/>',
      '</svg>',
    ].join('');

    const black = convertSvgToBlack(svg);

    assert.ok(!black.includes('<defs>'));
    assert.ok(black.includes('fill="#000000" stroke="#000000"'));
    assert.ok(black.includes('style="fill:#000000;stroke:#000000"'));
    // none is a deliberate absence, not a color
    assert.ok(black.includes('fill="none" stroke="none"'));
    assert.ok(!black.includes('ff0000') && !black.includes('00ff00'));
  });

  test('templates: a company PSD exports the PNGs, writes nothing under the brand and stays byte for byte', async () => {
    const root = stageBrand();
    const companyRoot = stageCompany(root, { 'app-mac-icon': fixturePsd(1024, 1024) });
    const companyBytes = fs.readFileSync(companyPsdPath(companyRoot, 'app-mac-icon'));

    const result = await runService(root, brandConfig());
    assert.strictEqual(result.status, 'success');
    assert.strictEqual(result.output.templates.processed, 1);
    assert.strictEqual(result.output.templates.missing.length, Object.keys(TEMPLATE_CONFIG).length - 1);

    assert.ok(!fs.existsSync(path.join(root, 'assets', 'templates')));
    assert.deepStrictEqual(fs.readFileSync(companyPsdPath(companyRoot, 'app-mac-icon')), companyBytes);

    // The export composite exists at template dimensions
    const iconPng = path.join(root, '.omega', 'assets', 'app', 'mac', 'icon.png');
    const meta = await require('sharp')(iconPng).metadata();
    assert.strictEqual(meta.width, 1024);
    assert.strictEqual(meta.height, 1024);

    // The logo layer was re-rastered in memory: the canvas center carries the
    // brandmark's red, where the fixture's own logo leaves white
    const [r, g] = await pixelAt(iconPng, 512, 512);
    assert.ok(r > 200 && g < 100, `center pixel rgb(${r},${g})`);

    // The icons op ran AFTER templates and used the composited icon.png
    // (its .icns must be newer than the composite it derives from)
    const icns = path.join(root, '.omega', 'assets', 'app', 'mac', 'icon.icns');
    assert.ok(fs.statSync(icns).mtimeMs >= fs.statSync(iconPng).mtimeMs);
  });

  // The brand's config names no company, so only the folder handed in can answer
  test('assets: a company folder handed in supplies the PSD and the font, and the reconcile keeps their exports', async () => {
    const root = stageBrand();
    const companyRoot = mkTmp('omega-assets-handed-');
    stageBrandTemplates(companyRoot, { 'app-mac-icon': fixturePsd(1024, 1024) });
    stageFont(companyRoot);

    const result = await runService(root, brandConfig({ font: 'TestFont-Regular' }), { companyRoot });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(result.output.logos.generated, ['wordmark', 'combomark']);
    assert.strictEqual(result.output.templates.processed, 1);
    assert.strictEqual(result.output.reconcile.removed, 0);
    assert.ok(derivedFiles(root).includes('app/mac/icon.png'));
  });

  test('templates: the brand PSD is processed and written back, and the company one of the same name is never read', async () => {
    const root = stageBrand();
    // An unreadable company PSD: reading it would fail the step
    const companyRoot = stageCompany(root, { 'app-mac-icon': Buffer.from('not a psd') });
    stageBrandTemplates(root, { 'app-mac-icon': fixturePsd(1024, 1024) });

    const result = await runService(root, brandConfig());
    assert.strictEqual(result.status, 'success');
    assert.strictEqual(result.output.templates.processed, 1);
    assert.strictEqual(fs.readFileSync(companyPsdPath(companyRoot, 'app-mac-icon'), 'utf8'), 'not a psd');

    // Written back with the brandmark in its logo layer, centered inside the
    // configured bounds and not at the fixture's 100,100
    const logo = readBrandPsd(root, 'app-mac-icon').children.find((l) => l.name === 'Main')
      .children.find((l) => l.name === 'Logo').children[0];
    const logoSize = Math.floor(0.575 * 1024);
    assert.strictEqual(logo.canvas.width, logoSize);
    assert.ok(logo.left > 79 && logo.top > 90, `logo at ${logo.left},${logo.top}`);
  });

  test('templates: text layers take brandConfig values and overflow shrinks the font', async () => {
    const root = stageBrand();
    stageBrandTemplates(root, {
      'social-og-image': fixturePsd(1200, 630, { textLayers: ['Brand Name', 'Brand Tagline'] }),
    });

    const config = brandConfig();
    config.brand.tagline = 'A very long fixture tagline that cannot possibly fit inside seventy percent of the canvas width without shrinking quite a lot first';

    const result = await runService(root, config);
    assert.strictEqual(result.status, 'success');
    assert.strictEqual(result.output.templates.processed, 1);

    const psd = readBrandPsd(root, 'social-og-image');
    const textFolder = psd.children.find((l) => l.name === 'Main').children.find((l) => l.name === 'Text');
    const nameLayer = textFolder.children.find((l) => l.name === 'Brand Name');
    const taglineLayer = textFolder.children.find((l) => l.name === 'Brand Tagline');

    assert.strictEqual(nameLayer.text.text, 'AB');
    assert.strictEqual(taglineLayer.text.text, config.brand.tagline);
    // 'AB' fits at 48pt; the long tagline had to shrink
    assert.strictEqual(nameLayer.text.style.fontSize, 48);
    assert.ok(taglineLayer.text.style.fontSize < 48, `tagline still ${taglineLayer.text.style.fontSize}pt`);

    const meta = await require('sharp')(path.join(root, '.omega', 'assets', 'social', 'og-image.png')).metadata();
    assert.strictEqual(meta.width, 1200);
    assert.strictEqual(meta.height, 630);
  });

  test('templates: a converged rerun from a company PSD exports nothing; a touched company PSD re-exports', async () => {
    const root = stageBrand();
    const companyRoot = stageCompany(root, { 'app-mac-icon': fixturePsd(1024, 1024) });
    await runService(root, brandConfig());

    const psdPath = companyPsdPath(companyRoot, 'app-mac-icon');
    const pngPath = path.join(root, '.omega', 'assets', 'app', 'mac', 'icon.png');
    const before = fs.statSync(pngPath).mtimeMs;

    const rerun = await runService(root, brandConfig());
    assert.strictEqual(rerun.output.templates.processed, 0);
    assert.strictEqual(rerun.output.templates.fresh, 1);
    assert.strictEqual(fs.statSync(pngPath).mtimeMs, before);

    // A company edit (mtime bump) reaches the brand: the export reruns
    const future = new Date(Date.now() + 5000);
    fs.utimesSync(psdPath, future, future);
    const touched = await runService(root, brandConfig());
    assert.strictEqual(touched.output.templates.processed, 1);
    assert.ok(fs.statSync(pngPath).mtimeMs > before);
  });

  test('templates: dry-run plans the process and writes nothing', async () => {
    const root = stageBrand();
    stageCompany(root, { 'app-mac-icon': fixturePsd(1024, 1024) });

    const result = await runService(root, brandConfig(), { options: { dryRun: true } });
    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(result.output.templates.planned, ['app-mac-icon']);
    assert.ok(!fs.existsSync(path.join(root, 'assets', 'templates')));
    assert.deepStrictEqual(derivedFiles(root), []);
  });

  test('templates: no PSDs anywhere is a quiet note, never a warn', async () => {
    const root = stageBrand(); // no company marker, no brand templates
    const result = await runService(root, brandConfig());

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(result.output.templates.missing.length, Object.keys(TEMPLATE_CONFIG).length);
    assert.strictEqual(result.output.templates.processed, 0);
  });

  test('brandmark: interactive generation via the logo API roots the whole derived set', async () => {
    const api = await startLogoApi();
    const root = stageBrand({ brandmark: false });
    const config = brandConfig();
    config.brand.description = 'A fixture brand';

    const tty = openTtyPrompt();
    try {
      const env = ownEnv({ MRLOGO_API_URL: api.url, LOGO_API_ID_TOKEN: 'test-token-123' });
      const running = runService(root, config, { options: { env } });
      await tty.answer('Logo prompt', 'geometric fox\r');
      const result = await running;

      assert.strictEqual(result.status, 'success');

      // The generated SVG landed as committed brand collateral
      assert.strictEqual(fs.readFileSync(path.join(root, 'assets', 'logo', 'brandmark.svg'), 'utf8'), GENERATED_SVG);

      // The request carried the token + the brand identity + the typed direction
      const post = api.requests.find((r) => r.method === 'POST');
      assert.strictEqual(post.authorization, 'Bearer test-token-123');
      assert.strictEqual(post.body.brandName, 'AB');
      assert.strictEqual(post.body.mode, 'brandmark');
      assert.strictEqual(post.body.description, 'A fixture brand. geometric fox');
      assert.deepStrictEqual(post.body.colors, ['#000000']);

      // And the rest of the service derived from it in the same run
      const colorSvg = fs.readFileSync(path.join(root, '.omega', 'assets', 'logo', 'brandmark', 'color-x.svg'), 'utf8');
      assert.strictEqual(colorSvg, GENERATED_SVG);
    } finally {
      tty.close();
      api.server.close();
    }
  });

  test('brandmark: a key the logo API refuses warns and leaves no file in its place, so the next run asks again', async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);
    const api = await startLogoApi({ refuse: true });
    t.after(() => api.server.close());
    const root = stageBrand({ brandmark: false });
    const before = snapshot(root);

    const options = { env: ownEnv({ MRLOGO_API_URL: api.url, MRLOGO_API_KEY: 'k'.repeat(43) }) };
    await runService(root, brandConfig(), { options });
    await runService(root, brandConfig(), { options });

    assert.match(lines.join('\n'), /⚠.*403/);
    assert.strictEqual(api.requests.length, 2);
    assert.deepStrictEqual(snapshot(root), before);
  });

  test('brandmark: dry runs never generate; non-interactive runs GENERATE when credentialed', async () => {
    const api = await startLogoApi();
    try {
      const env = ownEnv({ MRLOGO_API_URL: api.url, LOGO_API_ID_TOKEN: 'test-token-123' });

      // Dry run: interactive TTY, credential present: still no attempt
      const tty = openTtyPrompt();
      try {
        const dry = await runService(stageBrand({ brandmark: false }), brandConfig(), { options: { dryRun: true, env } });
        assert.strictEqual(dry.status, 'skipped');
        assert.strictEqual(api.requests.length, 0);
      } finally {
        tty.close();
      }

      // Headless with a credential: setting it IS the consent; the brandmark
      // mints and the whole leg runs to success. This is the pipeline story.
      const headless = await runService(stageBrand({ brandmark: false }), brandConfig(), { options: { env } });
      assert.strictEqual(headless.status, 'success');
      const mint = api.requests.find((request) => request.url === '/logos');
      assert.ok(mint, 'the logo API was called');
      assert.strictEqual(mint.body.brandName, 'AB');
    } finally {
      api.server.close();
    }
  });

  test('brandmark: MRLOGO_API_KEY rides the same Bearer transport (BEM resolves non-JWTs by api.privateKey)', async () => {
    const api = await startLogoApi();
    const root = stageBrand({ brandmark: false });

    try {
      const env = ownEnv({ MRLOGO_API_URL: api.url, MRLOGO_API_KEY: 'k'.repeat(43) });
      const result = await runService(root, brandConfig(), { options: { env } });

      assert.strictEqual(result.status, 'success');
      const post = api.requests.find((r) => r.method === 'POST');
      assert.strictEqual(post.authorization, `Bearer ${'k'.repeat(43)}`);
      assert.strictEqual(fs.readFileSync(path.join(root, 'assets', 'logo', 'brandmark.svg'), 'utf8'), GENERATED_SVG);
    } finally {
      api.server.close();
    }
  });

  for (const [held, key] of [['a', 'k'.repeat(43)], ['no', undefined]]) {
    test(`brandmark: with ${held} MrLogo key, a brand with none derives its files from its company's logos, and gets none of its own`, async () => {
      const api = await startLogoApi();
      const root = stageBrand({ brandmark: false });
      const companyRoot = mkTmp('omega-assets-company-logos-');
      for (const name of ['brandmark', 'wordmark']) {
        fs.mkdirSync(path.join(companyRoot, 'assets', 'logo'), { recursive: true });
        fs.writeFileSync(path.join(companyRoot, 'assets', 'logo', `${name}.svg`), BRANDMARK_SVG);
      }

      try {
        const env = ownEnv({ MRLOGO_API_URL: api.url, MRLOGO_API_KEY: key });
        const result = await runService(root, brandConfig(), { options: { env }, companyRoot });

        assert.strictEqual(result.status, 'success');
        assert.deepStrictEqual(api.requests, []);
        assert.deepStrictEqual(fs.readdirSync(path.join(root, 'assets', 'logo')), []);
        assert.strictEqual(fs.readFileSync(path.join(root, '.omega', 'assets', 'logo', 'brandmark', 'color-x.svg'), 'utf8'), BRANDMARK_SVG);
        // The company's wordmark derives its ladder too, and the reconcile keeps it
        assert.ok(derivedFiles(root).some((file) => file.startsWith('logo/wordmark/')));
        assert.strictEqual(result.output.reconcile.removed, 0);
      } finally {
        api.server.close();
      }
    });
  }

  test('starter: a brand whose company is not on this machine gets none and is told why, and once the folder is back the company\'s logo is used', async () => {
    const root = stageBrand({ brandmark: false });
    const env = ownEnv({ OMEGA_HOME: mkTmp('omega-assets-home-') });
    writeBrandConfig(root, { company: { id: 'away-co' } });
    const config = { ...brandConfig(), company: { id: 'away-co' } };
    const before = snapshot(root);

    const away = await runService(root, config, { options: { env }, companyRoot: null });

    assert.strictEqual(away.status, 'skipped');
    assert.match(away.reason, /away-co|not on this machine/);
    assert.deepStrictEqual(snapshot(root), before);

    const companyBrandRoot = writeTree({ 'company/assets/logo/brandmark.svg': BRANDMARK_SVG }, 'omega-assets-away-');
    recordBrand({ id: 'away-co', root: companyBrandRoot, name: 'Away Co', url: 'https://away-co.test' }, { env });
    const back = await runService(root, config, { options: { env }, companyRoot: path.join(companyBrandRoot, 'company') });

    assert.strictEqual(back.status, 'success');
    assert.deepStrictEqual(fs.readdirSync(path.join(root, 'assets', 'logo')), []);
    assert.strictEqual(fs.readFileSync(path.join(root, '.omega', 'assets', 'logo', 'brandmark', 'color-x.svg'), 'utf8'), BRANDMARK_SVG);
  });

  test('brandmark: a brand whose company is not on this machine asks MrLogo for none, for that logo would beat the company\'s', async () => {
    const api = await startLogoApi();
    try {
      const root = stageBrand({ brandmark: false });
      const env = ownEnv({ OMEGA_HOME: mkTmp('omega-assets-home-'), MRLOGO_API_URL: api.url, MRLOGO_API_KEY: 'k'.repeat(43) });
      writeBrandConfig(root, { company: { id: 'away-co' } });
      const before = snapshot(root);

      const result = await runService(root, { ...brandConfig(), company: { id: 'away-co' } }, { options: { env }, companyRoot: null });

      assert.strictEqual(result.status, 'skipped');
      assert.deepStrictEqual(api.requests, []);
      assert.deepStrictEqual(snapshot(root), before);
    } finally {
      api.server.close();
    }
  });

  test('reset: the flag resolves to kinds: bare = both, a value = that kind, unknown throws', () => {
    assert.deepStrictEqual(resolveResetKinds(undefined), []);
    assert.deepStrictEqual(resolveResetKinds(true), ['logos', 'templates']);
    assert.deepStrictEqual(resolveResetKinds('templates'), ['templates']);
    assert.deepStrictEqual(resolveResetKinds('templates,logos'), ['logos', 'templates']);
    assert.throws(() => resolveResetKinds('logo'), { message: /Unknown --reset-assets kind\(s\): logo/ });
  });

  test('reset: clearing one kind leaves the other kind and the brand sources alone', async () => {
    const root = stageBrand();
    stageBrandTemplates(root, { 'app-mac-icon': fixturePsd(1024, 1024) });
    await runService(root, brandConfig());
    const outDir = path.join(root, '.omega', 'assets');

    const logos = resetAssetsCache({ outDir, kinds: ['logos'] });

    assert.ok(logos.removed.includes('logo/brandmark'));
    assert.ok(logos.removed.includes('social/brandmark'));
    assert.ok(logos.removed.includes(path.join('app', 'mac', 'icon.icns')));
    // The templates kind's export survives; only it is left
    assert.deepStrictEqual(derivedFiles(root), ['app/mac/icon.png']);

    const templates = resetAssetsCache({ outDir, kinds: ['templates'] });

    assert.ok(templates.removed.includes(path.join('app', 'mac', 'icon.png')));
    assert.deepStrictEqual(derivedFiles(root), []);

    // Only .omega/assets/ is cache: the brand's committed sources are never touched
    assert.ok(fs.existsSync(path.join(root, 'assets', 'logo', 'brandmark.svg')));
    assert.ok(fs.existsSync(path.join(root, 'assets', 'templates', 'app-mac-icon.psd')));
  });

  test('assets: --reset-assets regenerates the derived set a converged rerun skips', async () => {
    const root = stageBrand();
    await runService(root, brandConfig());

    const files = derivedFiles(root);
    const before = mtimes(root, files);

    // Timestamps alone: the rerun has nothing to do
    const converged = await runService(root, brandConfig());
    assert.strictEqual(converged.output.process.synced, true);
    assert.deepStrictEqual(mtimes(root, files), before);

    // Forced: the cache is cleared, so the same walk rebuilds every file
    const forced = await runService(root, brandConfig(), { options: { resetAssets: true } });

    assert.strictEqual(forced.status, 'success');
    assert.deepStrictEqual(derivedFiles(root), files);
    assert.strictEqual(forced.output.process.generated, 20);
    assert.strictEqual(forced.output.icons.generated, 2);
    assert.strictEqual(forced.output.socialIcons.generated, 4);
    const after = mtimes(root, files);
    assert.strictEqual(files.filter((_, index) => after[index] === before[index]).length, 0);
  });

  test('assets: --reset-assets=templates re-exports the PSD and leaves the logo variants fresh', async () => {
    const root = stageBrand();
    stageCompany(root, { 'app-mac-icon': fixturePsd(1024, 1024) });
    await runService(root, brandConfig());

    const logoSvg = path.join(root, '.omega', 'assets', 'logo', 'brandmark', 'color-x.svg');
    const iconPng = path.join(root, '.omega', 'assets', 'app', 'mac', 'icon.png');
    const before = { logo: fs.statSync(logoSvg).mtimeMs, icon: fs.statSync(iconPng).mtimeMs };

    const result = await runService(root, brandConfig(), { options: { resetAssets: 'templates' } });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(result.output.templates.processed, 1);
    assert.strictEqual(result.output.process.synced, true);
    assert.strictEqual(fs.statSync(logoSvg).mtimeMs, before.logo);
    assert.ok(fs.statSync(iconPng).mtimeMs > before.icon);
  });

  test('assets: a dry run reports the reset and deletes nothing', async () => {
    const root = stageBrand();
    await runService(root, brandConfig());

    const files = derivedFiles(root);
    const before = mtimes(root, files);

    const result = await runService(root, brandConfig(), { options: { resetAssets: true, dryRun: true } });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(derivedFiles(root), files);
    assert.deepStrictEqual(mtimes(root, files), before);
  });

  // ─── Reconcile: writes delete what the sources do not derive ──────────
  test('reconcile: a stray inside an output dir goes, the derived set stays', async () => {
    const root = stageBrand();
    await runService(root, brandConfig());
    const files = derivedFiles(root);

    // Leftovers of an older shape, inside two operations' own output dirs
    fs.writeFileSync(path.join(root, '.omega', 'assets', 'logo', 'brandmark', 'color-64.webp'), 'stray');
    fs.writeFileSync(path.join(root, '.omega', 'assets', 'social', 'brandmark', 'color-64.png'), 'stray');

    const result = await runService(root, brandConfig());

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(result.output.reconcile.removed, 2);
    assert.deepStrictEqual(derivedFiles(root), files);
  });

  test('reconcile: only the operations\' own output dirs are swept', async () => {
    const root = stageBrand();
    await runService(root, brandConfig());

    // Inside .omega/assets/ but outside every output dir — out of boundary
    const outside = path.join(root, '.omega', 'assets', 'notes.txt');
    fs.writeFileSync(outside, 'not the assets service\'s');

    const result = await runService(root, brandConfig());

    assert.strictEqual(result.output.reconcile.removed, 0);
    assert.ok(fs.existsSync(outside));
  });

  test('reconcile: dropping a logo source removes everything it derived, and only that', async () => {
    const root = stageBrand();
    stageFont(root);
    await runService(root, brandConfig({ font: 'TestFont-Regular' }));
    assert.ok(derivedFiles(root).some((file) => file.startsWith('logo/wordmark/')));

    // The brand drops the wordmark source; no brand.font, so logo-gen (missing-only)
    // has nothing to regenerate it from
    fs.rmSync(path.join(root, 'assets', 'logo', 'wordmark.svg'));

    const result = await runService(root, brandConfig());

    assert.strictEqual(result.status, 'success');
    // 2 SVGs + 5 sizes × 2 variants
    assert.strictEqual(result.output.reconcile.removed, 12);
    const files = derivedFiles(root);
    assert.ok(!files.some((file) => file.startsWith('logo/wordmark/')));
    assert.ok(files.some((file) => file.startsWith('logo/combomark/')));
    assert.ok(files.includes('logo/brandmark/color-x.svg'));
  });

  test('reconcile: exports derived from a company PSD stay', async () => {
    const root = stageBrand();
    stageCompany(root, { 'app-mac-icon': fixturePsd(1024, 1024) });

    const result = await runService(root, brandConfig());

    assert.strictEqual(result.output.reconcile.removed, 0);
    assert.ok(derivedFiles(root).includes('app/mac/icon.png'));
  });

  test('reconcile: a removed PSD takes its exports with it, the app icon stays', async () => {
    const root = stageBrand();
    stageBrandTemplates(root, { 'app-mac-icon': fixturePsd(1024, 1024) });
    await runService(root, brandConfig());
    assert.ok(derivedFiles(root).includes('app/mac/icon.png'));

    fs.rmSync(path.join(root, 'assets', 'templates', 'app-mac-icon.psd'));

    const result = await runService(root, brandConfig());

    assert.strictEqual(result.output.reconcile.removed, 1);
    const files = derivedFiles(root);
    assert.ok(!files.includes('app/mac/icon.png'));
    assert.ok(files.includes('app/mac/icon.icns'));
  });

  test('reconcile: set → unset → rerun converges once and stays converged', async () => {
    const root = stageBrand();
    stageFont(root);
    await runService(root, brandConfig({ font: 'TestFont-Regular' }));

    fs.rmSync(path.join(root, 'assets', 'logo', 'wordmark.svg'));
    const unset = await runService(root, brandConfig());
    assert.strictEqual(unset.output.reconcile.removed, 12);

    const files = derivedFiles(root);
    const before = mtimes(root, files);
    const rerun = await runService(root, brandConfig());

    assert.strictEqual(rerun.output.reconcile.removed, 0);
    assert.deepStrictEqual(derivedFiles(root), files);
    assert.deepStrictEqual(mtimes(root, files), before);
  });

  test('reconcile: a dry run names the leftovers and deletes nothing', async () => {
    const root = stageBrand();
    await runService(root, brandConfig());

    const stray = path.join(root, '.omega', 'assets', 'social', 'brandmark', 'legacy-touch-icon.png');
    fs.writeFileSync(stray, 'stray');

    const result = await runService(root, brandConfig(), { options: { dryRun: true } });

    assert.strictEqual(result.output.reconcile.planned, 1);
    assert.ok(fs.existsSync(stray));
  });

  describe('on the emulators', { skip: needs('firebase', 'java') }, () => {
    let google;
    before(async () => { google = await startProjects('mrlogo'); });
    after(() => google?.stop());

    test('brandmark: operator SA ensures the brand\'s own product user and generates with ITS api key', async () => {
      const api = await startLogoApi();
      const root = stageBrand({ brandmark: false });
      const config = brandConfig();
      config.brand.contact = { email: 'support@fixture-brand.test' };

      // The user already exists on MrLogo, its doc carries the private key
      const project = google.project();
      await project.addUser({ uid: 'mrlogo-uid-1', email: 'support@fixture-brand.test', password: 'its-own-password' });
      await project.seed('users/mrlogo-uid-1', { api: { privateKey: 'pk-fixture-brand-key' } });

      try {
        const result = await runService(root, config, { options: { env: ownEnv({ MRLOGO_API_URL: api.url, MRLOGO_SERVICE_ACCOUNT: project.keyFile }) } });

        assert.strictEqual(result.status, 'success');
        assert.deepStrictEqual(project.writes(), [], 'the product user is reused, never made again');
        const post = api.requests.find((r) => r.method === 'POST');
        assert.strictEqual(post.authorization, 'Bearer pk-fixture-brand-key');
      } finally {
        api.server.close();
      }
    });
  });
});
