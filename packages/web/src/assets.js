/**
 * The asset pipeline over ordered LAYER ROOTS (site, active theme, base, core).
 * A layer ships `main`, `pages/` and `layouts/` under `js/` and `css/`; a theme
 * layer also ships `_theme.scss` and `_theme.js`.
 *
 * Page and layout files never replace each other: every layer's file for a key
 * loads, core first and the consumer last, so a manifest key holds a LIST.
 * `main` is the one REPLACE lane: the first layer wins, and it extends the
 * layers below by importing `omega:main`.
 * The whole contract: docs/web/index.md § Key contracts.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const sass = require('sass');
const Logger = require('@omega.js/devkit/logger');
const { bundle } = require('@omega.js/devkit/bundle');
const { isInside } = require('@omega.js/devkit/typed-path');
const { collectLayered, collectProviders } = require('./layers.js');
const { collectSectionAssets } = require('./sections.js');
const { collectHeroAnimations } = require('./hero-animations.js');
const { resolvePathPrefix, prefixCss } = require('./path-prefix.js');
const { checkThemeVocabulary } = require('./theme-vocabulary.js');
const { readFontMetricsFile, systemFontMetrics } = require('./font-metrics.js');
const { readEntryOutputs } = require('./entry-outputs.js');
const { consumerAliasPlugin } = require('./consumer-aliases.js');
const { PACKAGE_ROOT } = require('./utils/package-root.js');

// Variables
const logger = new Logger('assets');

// A page file is an ENTRY when it's a per-page index.js/index.scss, or a flat
// file at most two segments below pages/ (pages/index.js, pages/blog/[slug].js).
// Deeper non-index files are helpers (checkout modules/, account sections/),
// and an underscore basename is a shared partial, in js as in sass.
function isPageEntry(rel) {
  const base = path.basename(rel);
  if (base.startsWith('_')) return false;
  if (base === 'index.js' || base === 'index.scss') return true;
  return rel.split('/').length <= 3; // 'pages' + up to 2 segments
}

function pageKey(rel) {
  return rel.replace(/^pages\//, '').replace(/\.(js|scss)$/, '');
}

// A layout file is an entry at ANY depth — its key IS the layout name a page
// writes in frontmatter (`layout: modules/utilities/redirect`), which the
// layout tree nests as deeply as it likes. Underscore basenames stay partials,
// the same convention pages use in both languages.
function layoutKey(rel) {
  if (path.basename(rel).startsWith('_')) return null;
  return rel.replace(/^layouts\//, '').replace(/\.(js|scss)$/, '');
}

/**
 * The layered entry list for one asset lane: every layer that ships a file for
 * a key, in LOAD order: core first, the consumer last. The list is the
 * reverse of the layer chain, which is resolution order (first layer wins).
 * @param {Map<string, Array<{dir: string, file: string}>>} providers - collectProviders output
 * @param {function(string): (string|null)} keyOf - relative path → manifest key, or null for a non-entry
 * @param {function(string): string} suffixOf - layer root → output-name suffix
 * @returns {Map<string, Array<{ file: string, ownerRoot: string, suffix: string }>>}
 */
function laneEntries(providers, keyOf, suffixOf) {
  const lanes = new Map();

  for (const [rel, list] of providers) {
    const key = keyOf(rel);
    if (key == null) continue;
    lanes.set(key, [...list].reverse().map(({ dir, file }) => {
      const ownerRoot = path.dirname(dir);
      return { file, ownerRoot, suffix: suffixOf(ownerRoot) };
    }));
  }

  return lanes;
}

// Wildcard segments use the Next.js filename convention (Windows-safe):
// js/pages/blog/[slug].js → key blog/[slug] matches any /blog/<segment> page.
const WILDCARD_SEGMENT = /^\[[^\]/]+\]$/;

/**
 * Resolve one manifest bucket's entry for a key: the exact key, then
 * `<key>/index`, then wildcard keys, where a `[name]` segment matches exactly
 * one URL segment and a trailing `/index` never consumes one. The most-literal
 * wildcard wins; ties break by name, so the result never varies.
 * @param {object|undefined} map - manifest bucket (js.pages / js.layouts / css.pages / css.layouts)
 * @param {string} base - the key ('/' → 'index', /blog/hi → 'blog/hi', a layout's name)
 * @returns {Array<string|object>|null} the lane's entries in load order (js urls,
 *   css `{ href }` / `{ inline }` sheets), or null
 */
function resolvePageAsset(map, base) {
  if (!map) return null;
  const exact = map[base] ?? map[`${base}/index`];
  if (exact != null) return exact;

  const baseSegments = base.split('/');
  const matches = Object.keys(map).filter((key) => {
    if (!key.includes('[')) return false;
    const segments = key.replace(/\/index$/, '').split('/');
    if (segments.length !== baseSegments.length) return false;
    return segments.every((seg, i) => WILDCARD_SEGMENT.test(seg) || seg === baseSegments[i]);
  });
  if (!matches.length) return null;

  const literals = (key) => key.split('/').filter((seg) => !WILDCARD_SEGMENT.test(seg)).length;
  matches.sort((a, b) => literals(b) - literals(a) || a.localeCompare(b));
  return map[matches[0]];
}

/**
 * Build the js + css bundles for a site, returning the asset manifest.
 * @param {object} options
 * @param {string[]} options.layers - ordered layer roots; `options.themeRoots` names the theme dirs among them
 * @param {string} options.outDir - site output dir; `themesDir` and `coreDir` back the import aliases
 * @param {string[]} [options.sectionRoots] - section/component/hero roots, consumer first, then theme layers
 * @param {string} [options.pathPrefix] - base path for emitted `url()`s; manifest URLs stay root-relative
 * @param {boolean} [options.dev] - stable names, no minify, so rendered HTML survives an asset rebuild
 * @param {function} [options.warn] - warning sink (default the devkit logger); `env` is the environment bundle() reads (default: process.env)
 * @param {'css'|'js'} [options.only] - one half; css-only writes no js, so dev hot-swaps instead of reloading
 * @returns {Promise<{ js: object, css: object }>}
 */
async function buildAssets(options) {
  const manifest = { js: { pages: {}, layouts: {} }, css: { pages: {}, layouts: {} } };
  // Explicit (resolveThemeLayers output) — a consumer-local theme dir can't
  // be recognized by its parent dir, so callers name the theme roots.
  const themeRoots = options.themeRoots;
  // Every layer's file for a key is built, so their outputs need distinct
  // names: the suffix names the OWNING layer. Core is the unsuffixed floor, a
  // theme carries its own id, and the consumer layer — the chain holds exactly
  // one — is `.site`.
  const layerSuffix = (layerRoot) => {
    if (layerRoot === options.coreDir) return '';
    if (themeRoots.includes(layerRoot)) return `.${path.basename(layerRoot)}`;
    return '.site';
  };
  // The section asset lanes: every resolved section/component, plus the hero
  // animations, which ride the SAME lanes by design: one
  // `{ kind, id, scss, js }` list, so the sass importer and the bundle's
  // registry take a hero folder with no special case.
  const sectionAssets = [
    ...collectSectionAssets(options.sectionRoots || []),
    ...collectHeroAnimations(options.sectionRoots || []),
  ];

  if (options.only !== 'css') {
    // ---- JS entries: layered union of page modules + the main bundle
    const jsDirs = options.layers.map((layer) => path.join(layer, 'js')).filter((dir) => fs.existsSync(dir));
    // The framework's own layers: theme roots + core (the orphan guard
    // answers to consumer files only).
    const frameworkLayers = new Set([...themeRoots, options.coreDir]);
    const entryPoints = {};
    const keyBySpecifier = new Map();
    // The orphan guard: the CONSUMER files isPageEntry passed over, minus the `_` partials
    // it rejects by name. Judged against the bundle graph below.
    const consumerJsDirs = new Set(jsDirs.filter((dir) => !frameworkLayers.has(path.dirname(dir))));
    const notEntries = [];

    const jsPageProviders = collectProviders(jsDirs, /^pages\/.*\.js$/);
    for (const [rel, providers] of jsPageProviders) {
      if (isPageEntry(rel) || path.basename(rel).startsWith('_')) continue;
      for (const { dir, file } of providers) {
        if (consumerJsDirs.has(dir)) notEntries.push(file);
      }
    }

    // Page and layout modules ride ONE rule: every layer's file is an
    // entry, and the manifest keeps them in load order.
    const jsLanes = [
      ['pages', laneEntries(jsPageProviders, (rel) => (isPageEntry(rel) ? pageKey(rel) : null), layerSuffix)],
      ['layouts', laneEntries(collectProviders(jsDirs, /^layouts\/.*\.js$/), layoutKey, layerSuffix)],
    ];
    for (const [bucket, lanes] of jsLanes) {
      for (const [key, entries] of lanes) {
        // Sized up front so the metafile pass can fill each layer's slot by
        // index — esbuild reports outputs in its own order.
        manifest.js[bucket][key] = new Array(entries.length);
        entries.forEach(({ file, suffix }, slot) => {
          entryPoints[`${bucket}/${key}${suffix}`] = `omega-boot:${file}`;
          keyBySpecifier.set(file, [bucket, key, slot]);
        });
      }
    }

    const mainJs = collectLayered(jsDirs, /^main\.js$/).get('main.js');
    if (mainJs) {
      entryPoints.main = `omega-boot:${mainJs}`;
      keyBySpecifier.set(mainJs, ['main']);
    }

    // The first-paint entry: layered like main.js, but deliberately NOT wrapped
    // in the boot stub. The stub's import pulls in the web runtime, and this
    // script exists to run without it, from the head, ahead of the main bundle.
    const firstPaintJs = collectLayered(jsDirs, /^first-paint\.js$/).get('first-paint.js');
    if (firstPaintJs) {
      entryPoints['first-paint'] = firstPaintJs;
      keyBySpecifier.set(firstPaintJs, ['firstPaint']);
    }

    const bootRuntime = path.resolve(PACKAGE_ROOT, 'runtime', 'boot.js');

    const bootPlugin = {
      name: 'omega-boot',
      setup(build) {
        // Boot stubs around runtime/boot.js. A LAYOUT module is handed over as
        // its NAMESPACE: its default export is optional, and naming `default`
        // here makes esbuild warn on every build. Main and page modules keep the
        // default import, where a missing export is a typo esbuild reports.
        build.onResolve({ filter: /^omega-boot:/ }, (args) => ({
          path: args.path.slice('omega-boot:'.length),
          namespace: 'omega-boot',
        }));
        build.onLoad({ filter: /.*/, namespace: 'omega-boot' }, (args) => {
          const isMain = args.path === mainJs;
          const spec = keyBySpecifier.get(args.path);
          const isLayout = Boolean(spec) && spec[0] === 'layouts';
          const boot = isMain ? 'bootMain' : (isLayout ? 'bootLayout' : 'bootPage');
          const lines = [
            `import { ${boot} } from ${JSON.stringify(bootRuntime)};`,
            isLayout
              ? `import * as mod from ${JSON.stringify(args.path)};`
              : `import mod from ${JSON.stringify(args.path)};`,
            `${boot}(mod);`,
          ];
          // Section-JS lane: the main stub imports every section.js (and
          // every hero animation's script.js) and registers the id → init
          // map; bootSections inits per [data-omega-<kind>="<id>"] element
          // after the main boot.
          const jsEntries = isMain ? sectionAssets.filter((entry) => entry.js) : [];
          if (jsEntries.length) {
            lines[0] = `import { bootMain, bootSections } from ${JSON.stringify(bootRuntime)};`;
            const registry = { section: [], component: [], hero: [] };
            jsEntries.forEach((entry, i) => {
              lines.push(`import sectionInit${i} from ${JSON.stringify(entry.js)};`);
              registry[entry.kind].push(`${JSON.stringify(entry.id)}: sectionInit${i}`);
            });
            lines.push(`bootSections({ section: { ${registry.section.join(', ')} }, component: { ${registry.component.join(', ')} }, hero: { ${registry.hero.join(', ')} } });`);
          }
          return { resolveDir: path.dirname(args.path), contents: lines.join('\n') };
        });

        // `omega:<name>` resolves from the layers strictly BELOW the importer's
        // own: resolving upward would be a cycle that drops core out of the
        // graph. The sass twin only skips the importing file itself. An importer
        // outside every layer scans the whole chain.
        build.onResolve({ filter: /^omega:/ }, (args) => {
          const name = args.path.slice('omega:'.length);
          const importer = path.resolve(args.importer);
          const importerLayer = options.layers.findIndex((root) => importer !== path.resolve(root) && isInside(root, importer));
          for (const root of options.layers.slice(importerLayer + 1)) {
            for (const candidate of [path.join(root, 'js', `${name}.js`), path.join(root, `${name}.js`)]) {
              if (fs.existsSync(candidate)) return { path: candidate };
            }
          }
          // Nothing below ships it — esbuild's own "Could not resolve" says so.
          return null;
        });

        // The walk includes each shadowed packaged theme: a consumer theme
        // standing in for `classy` with no `_theme.js` INHERITS that skin's
        // behaviors, as its `_theme.scss` inherits the sheet. Base still answers
        // for a theme with a new id, which shadows nothing.
        const themeResolveRoots = withShadowedTwins(themeRoots, options);
        // Asset alias: __theme__ → active theme (base fallback)
        build.onResolve({ filter: /^__theme__\// }, (args) => {
          const rest = args.path.slice('__theme__/'.length);
          for (const root of themeResolveRoots) {
            if (fs.existsSync(path.join(root, rest))) return { path: path.join(root, rest) };
          }
          return { path: path.join(themeResolveRoots[0] || options.themesDir, rest) };
        });
      },
    };

    // devkit's bundle() composes the shared parts (deps hook, `@dev-only` strip,
    // minify by mode, a source map in every mode, the timing line), so only the
    // boot plugin and entry shape live here. `omega dev` calls this again for each
    // batch of saves its watcher tells, with dev as the OUTPUT rule.
    const result = await bundle({
      frameworkRoot: PACKAGE_ROOT,
      entries: entryPoints,
      dev: Boolean(options.dev),
      // ESM + splitting is load-bearing: shared modules (the web runtime
      // instance, the boot runtime) go into one chunk the browser evaluates
      // once, so the instance survives across the main and page bundles.
      format: 'esm',
      splitting: true,
      outdir: path.join(options.outDir, 'assets', 'js'),
      entryNames: options.dev ? '[dir]/[name]' : '[dir]/[name]-[hash]',
      chunkNames: 'chunks/[name]-[hash]',
      plugins: [bootPlugin, consumerAliasPlugin({ coreDir: options.coreDir, themesDir: options.themesDir })],
      define: { 'process.env.NODE_ENV': options.dev ? '"development"' : '"production"' },
      env: options.env,
    });

    // Entry URLs, and `js.imports`: each entry's static chunks, the page's
    // modulepreload list.
    readEntryOutputs(result.metafile, options.outDir, keyBySpecifier, manifest.js);

    // ---- Orphaned page modules: a consumer `js/pages/` file no entry imports is
    // dead code, and its page ships with no JS. The bundle graph judges, not the
    // path. Framework layers are skipped: `@dev-only` blocks are stripped before
    // esbuild records inputs, so core's dev-only helpers would read as orphans.
    const bundled = new Set(Object.keys(result.metafile.inputs).map((input) => path.resolve(input)));
    const orphans = notEntries.filter((abs) => !bundled.has(abs));
    const warn = options.warn || logger.warn.bind(logger);
    if (orphans.length) {
      warn(
        `js/pages/ modules NOTHING loads — not page entries, and no entry imports them, so these `
        + `pages ship with no JS: ${orphans.join(', ')}\n`
        + `  the fix for a FAMILY of pages: one \`[name]\` wildcard entry serving every URL under it `
        + `(js/pages/blog/[slug].js, or js/pages/dashboard/agents/[id]/index.js deeper)\n`
        + `  the fix for ONE page: a page entry is an \`index.js\` at any depth (js/pages/dashboard/agents/edit/index.js), `
        + `or a flat file of 3 segments or fewer (js/pages/dashboard/agents.js)\n`
        + `  a deliberate helper is imported by its page entry, or named with a leading underscore (js/pages/legal/_document.js)`,
      );
    }

    // ---- `js/modules/` is not an asset lane: nothing builds it, and a directory
    // that silently ships nothing is a trap, so the build names it. Shared code
    // goes in `js/libs/`, imported normally (docs/web/libs.md).
    const strayModuleDirs = options.layers
      .map((layer) => path.join(layer, 'js', 'modules'))
      .filter((dir) => fs.existsSync(dir) && fs.readdirSync(dir).some((file) => file.endsWith('.js')));
    if (strayModuleDirs.length) {
      warn(
        `js/modules/ is not an asset lane — nothing builds these directories, so their files ship `
        + `nowhere: ${strayModuleDirs.join(', ')}\n`
        + `  the fix: move shared modules to js/libs/ and import them from js/main.js or a page module\n`
        + `  a script that belongs to ONE layout goes in js/layouts/<layout>.js\n`
        + `  contract: docs/web/libs.md`,
      );
    }
  }

  if (options.only === 'js') return manifest;

  // ---- CSS: the main bundle + page styles. `omega:` imports resolve through
  // the LAYER ROOTS (a bare `@use 'theme'` would resolve relative to the
  // importing file first — beating any layering — so layered lookups use an
  // explicit scheme, which sass never resolves relatively).
  const cssDirs = options.layers.map((layer) => path.join(layer, 'css')).filter((dir) => fs.existsSync(dir));
  const importers = [layeredFileImporter(options.layers), sectionsImporter(sectionAssets)];
  const pathPrefix = resolvePathPrefix(options.pathPrefix);
  const emitCss = (rawCss, rel) => {
    // Base path before the hash: the digest names the bytes actually
    // served, and a theme sheet's `url(/assets/fonts/…)` is out of reach of
    // every HTML pass. No prefix → the sheet is untouched.
    const css = prefixCss(rawCss, pathPrefix);
    const hash = crypto.createHash('md5').update(css).digest('hex').slice(0, 8);
    const outRel = path.join('assets', 'css', options.dev ? `${rel}.css` : rel.replace(/(\.css)?$/, `-${hash}.css`));
    fs.mkdirSync(path.dirname(path.join(options.outDir, outRel)), { recursive: true });
    fs.writeFileSync(path.join(options.outDir, outRel), css);
    return `/${outRel}`;
  };
  // A small page or layout sheet ships as css TEXT (`{ inline }`) rather than a
  // url (`{ href }`), so it never costs a request. Dev is exempt: a stable
  // blocking link is what keeps a watch rebuild flash-free.
  const inlineOrEmitCss = (rawCss, rel) => {
    const css = escapeStyleText(prefixCss(rawCss, pathPrefix));
    if (!options.dev && Buffer.byteLength(css) <= INLINE_MAX_BYTES) return { inline: css };
    return { href: emitCss(rawCss, rel) };
  };
  const compileScss = (file, ownerRoot) => sass.compile(file, {
    importers,
    loadPaths: [ownerRoot, path.join(ownerRoot, 'css'), ...options.layers, ...cssDirs],
    style: options.dev ? 'expanded' : 'compressed',
    // No byte-order mark: inside a <style> it joins the first rule's selector, and that
    // rule matches nothing. Every page and sheet is UTF-8, so nothing needs one.
    charset: false,
    quietDeps: true,
    // Classy-era legacy patterns only: new core css (tokens/) compiles with
    // ZERO deprecations (pinned in test/styles/tokens.test.js); this list shrinks as
    // the theme sheets are rewritten. 'mixed-decls' is standard Dart Sass
    // behavior, so silencing it WARNS.
    silenceDeprecations: ['import', 'global-builtin', 'color-functions', 'legacy-js-api'],
  });

  const mainScss = collectLayered(cssDirs, /^main\.scss$/).get('main.scss');
  // Held past the block: the font lane below reads the SHEET for its preloads.
  let mainCss = null;
  if (mainScss) {
    const { css, loadedUrls } = compileScss(mainScss, path.dirname(path.dirname(mainScss)));
    // The metric-matched fallback faces go in HERE, on the compiled
    // sheet, before the emit and before the critical extractor, so the
    // inlined block and the deferred sheet carry the same faces and the same
    // stacks, and a swap moves nothing.
    mainCss = injectFallbackFonts(css, options);
    manifest.css.main = emitCss(mainCss, 'main');
    // The compiled bundle, with the files Sass loaded for it, is the only honest place to
    // ask whether the active theme has Bootstrap's rules and the shared vocabulary at all.
    checkThemeVocabulary({ css: mainCss, loadedUrls, themeRoots, warn: options.warn });
    // The first-paint subset the head inlines, so the sheet above can
    // stop render-blocking. Dev is exempt: it never purges either, and a
    // stable blocking link is what keeps a watch rebuild flash-free.
    manifest.css.critical = options.dev ? '' : await extractCriticalCss({
      css: prefixCss(mainCss, pathPrefix),
      // The consumer's own templates first (its nav override is the markup
      // that actually paints), then the theme layers, then core.
      roots: [...new Set([...(options.sectionRoots || []), ...options.layers])],
      warn: options.warn,
    });
  }

  // Page and layout css on the SAME rule as their js twins: every
  // layer's sheet for a key compiles to its own bundle, and the manifest keeps
  // them in load order, so the head links core's first and the consumer's last:
  // the cascade decides, not a replacement.
  const cssLanes = [
    ['pages', laneEntries(collectProviders(cssDirs, /^pages\/.*\.scss$/), (rel) => (isPageEntry(rel) ? pageKey(rel) : null), layerSuffix)],
    ['layouts', laneEntries(collectProviders(cssDirs, /^layouts\/.*\.scss$/), layoutKey, layerSuffix)],
  ];
  // A sheet that compiles to NOTHING is never emitted: the head links page sheets
  // as render-blocking, so even an empty request holds the first paint. A small
  // one inlines (INLINE_MAX_BYTES). The split is per sheet and keeps load order,
  // so a heavy layer's link sits beside a light one's block.
  for (const [bucket, lanes] of cssLanes) {
    for (const [key, entries] of lanes) {
      const sheets = entries
        .map(({ file, ownerRoot, suffix }) => ({ css: compileScss(file, ownerRoot).css, rel: path.join(bucket, `${key}${suffix}`) }))
        .filter(({ css }) => css.trim() !== '')
        .map(({ css, rel }) => inlineOrEmitCss(css, rel));
      if (sheets.length) manifest.css[bucket][key] = sheets;
    }
  }

  // ---- Fonts: every layer's fonts/ dir lands at /assets/fonts, first layer
  // wins, names never hashed because theme css writes the src URLs. The union is
  // then pruned to faces some sheet references. A partial build (options.only)
  // skips the prune: its css set is not the full picture.
  const fontDirs = fontLayers(options).map((layer) => path.join(layer, 'fonts')).filter((dir) => fs.existsSync(dir));
  const copiedFonts = [];
  for (const [rel, abs] of collectLayered(fontDirs)) {
    const dest = path.join(options.outDir, 'assets', 'fonts', rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(abs, dest);
    copiedFonts.push(rel);
  }
  if (!options.only && copiedFonts.length > 0) {
    let cssText = '';
    const readCssTree = (dir) => {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          readCssTree(abs);
        } else if (entry.name.endsWith('.css')) {
          cssText += fs.readFileSync(abs, 'utf8');
        }
      }
    };
    readCssTree(path.join(options.outDir, 'assets', 'css'));
    // The tree is not the whole picture: an inlined sheet never reaches disk, and
    // a face only that sheet declares would look unreferenced and be deleted out
    // from under the page that needs it.
    cssText += inlinedSheetCss(manifest.css);
    for (const rel of copiedFonts) {
      const urlRel = rel.split(path.sep).join('/');
      if (!cssText.includes(urlRel) && !cssText.includes(path.basename(rel))) {
        fs.rmSync(path.join(options.outDir, 'assets', 'fonts', rel), { force: true });
      }
    }
  }

  // ---- Font preloads: the first-paint faces, kept to the ones a browser can
  // FETCH. A theme can inherit @font-face rules without their files, and a
  // preload for a file nothing wrote is a sure 404. Local URLs stay
  // root-relative: the html pass mounts them (path-prefix.js).
  const fetchable = (url) => (
    ABSOLUTE_URL.test(url) ? true : fs.existsSync(path.join(options.outDir, url.slice(1)))
  );
  manifest.fontPreloads = mainCss === null ? [] : firstPaintFontFaces(mainCss, options.warn).filter(fetchable);

  return manifest;
}

// A @font-face block and the pieces of it the preload rule reads. Font-face
// bodies never nest braces, so the block match is exact.
const FONT_FACE_BLOCK = /@font-face\s*\{([^}]*)\}/gi;
const FONT_FACE_FAMILY = /font-family\s*:\s*([^;}]+)/i;
const FONT_FACE_SRC = /src\s*:/i;
const FONT_FACE_UNICODE_RANGE = /unicode-range\s*:\s*([^;}]+)/i;
const FONT_SRC_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^'")]*))\s*\)/gi;

// A src that names another origin: absolute (https:, and `data:` for that
// matter) or protocol-relative.
const ABSOLUTE_URL = /^(?:\/\/|[a-z][a-z0-9+.-]*:)/i;

/**
 * The value of a face's `src:` descriptor, ended at the first `;` OUTSIDE
 * url() and outside quotes. A `data:font/woff2;base64,…` URI carries a
 * semicolon of its own, and stopping there swallowed every later source in
 * the same face — the real file among them included.
 * @param {string} body - a @font-face block body
 * @returns {string|null} the descriptor value, null when the face declares none
 */
function readSrcDescriptor(body) {
  const start = FONT_FACE_SRC.exec(body);
  if (!start) return null;

  const from = start.index + start[0].length;
  let depth = 0;
  let quote = null;
  let i = from;
  for (; i < body.length; i += 1) {
    const char = body[i];
    if (quote) {
      if (char === quote && body[i - 1] !== '\\') quote = null;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '(') {
      depth += 1;
    } else if (char === ')') {
      depth = Math.max(0, depth - 1);
    } else if (char === ';' && depth === 0) {
      break;
    }
  }

  return body.slice(from, i);
}

// Basic latin — the block the first viewport's copy is written in.
const BASIC_LATIN_MAX = 0xFF;

/**
 * Does a `unicode-range` descriptor cover any basic-latin codepoint? Every
 * form reduces to its LOWEST codepoint: `U+0131` is its own value, `U+0100-02BA`
 * its start, and a `U+00??` wildcard the digits with `?` read as 0 — so a range
 * reaches basic latin exactly when that value is at or below U+00FF.
 * @param {string} descriptor - the raw comma-separated descriptor value
 * @returns {boolean}
 */
function coversBasicLatin(descriptor) {
  return descriptor.split(',').some((token) => {
    const match = /^\s*u\+([0-9a-f?]{1,6})/i.exec(token);

    return !!match && parseInt(match[1].replace(/\?/g, '0'), 16) <= BASIC_LATIN_MAX;
  });
}

/**
 * The first-paint faces of a compiled stylesheet: the woff2 files the head
 * preloads. The rule reads what the CSS DECLARES, never a file name: a face with
 * no `unicode-range`, or one reaching basic latin. Italic faces count too, since
 * headlines render their accent as an <em>. A page-relative src is skipped and
 * named, because it resolves against the PAGE.
 * The contract: docs/web/index.md § Key contracts.
 * @param {string} css - a compiled bundle, URLs as the sheet carries them
 * @param {function} [warn] - warning sink (default the devkit logger)
 * @returns {string[]} the face URLs, deduped and sorted
 */
function firstPaintFontFaces(css, warn) {
  const report = warn || logger.warn.bind(logger);
  const urls = new Set();
  for (const [, body] of String(css).matchAll(FONT_FACE_BLOCK)) {
    const range = FONT_FACE_UNICODE_RANGE.exec(body);
    if (range && !coversBasicLatin(range[1])) continue;

    const src = readSrcDescriptor(body);
    if (src === null) continue;

    const family = FONT_FACE_FAMILY.exec(body);
    for (const [, doubleQuoted, singleQuoted, bare] of src.matchAll(FONT_SRC_URL)) {
      const url = (doubleQuoted ?? singleQuoted ?? bare).trim();
      if (!/\.woff2(?:[?#]|$)/i.test(url)) continue;

      if (!url.startsWith('/') && !ABSOLUTE_URL.test(url)) {
        report(
          `@font-face ${family ? family[1].trim() : '(unnamed)'}: src "${url}" is page-relative, `
          + 'so it is NOT preloaded — a relative font URL resolves against the page that links it, '
          + 'and every route below the root would ask for a path this build never wrote\n'
          + '  the fix: write the src root-relative (url(/assets/fonts/…)), which is where the '
          + 'asset lane copies every layer\'s fonts/ dir',
        );
        continue;
      }

      urls.add(url);
    }
  }

  return [...urls].sort();
}

/**
 * Every sheet the manifest carries as css TEXT rather than as a file:
 * the page and layout entries that inlined. The font prune reads these beside
 * the emitted css tree, since a face an inlined sheet declares is referenced
 * exactly as surely as one an emitted sheet does.
 * @param {object} css - the manifest's css bucket
 * @returns {string} the inlined sheets, concatenated
 */
function inlinedSheetCss(css) {
  return ['pages', 'layouts']
    .flatMap((bucket) => Object.values(css[bucket] || {}).flat())
    .filter((sheet) => sheet && sheet.inline)
    .map((sheet) => sheet.inline)
    .join('');
}

// ─── Metric-matched fallback faces ───────────────────────────────────────────

// A face's style descriptor, and the `--omega-font-*` type stacks the theme
// tokens carry. A custom property's value is verbatim text (sass never
// normalizes it), so the rewrite below edits it in place rather than
// reprinting it.
const FONT_FACE_STYLE = /font-style\s*:\s*([^;}]+)/i;
const FONT_TOKEN_DECLARATION = /--omega-font-[a-z0-9-]*\s*:\s*([^;}]+)/gi;

// Where the asset lane mounts every layer's fonts/ dir, and so the one prefix
// a face's src can carry back to a file on disk.
const FONTS_MOUNT = '/assets/fonts/';

/**
 * Generate a metric-matched fallback face per vendored family and name it in
 * the stacks, so the font swap moves no text (docs/shared/theming.md).
 * It must run BEFORE the critical extractor: the swap is free only when the
 * inlined block and the deferred sheet carry the same faces and stacks.
 * A family it cannot cover is skipped, never fatal: silently when this build
 * ships no file to measure, with one warning when the stack names no system
 * family the metrics table knows.
 * @param {string} css - the compiled main bundle
 * @param {object} options - buildAssets options (layers, warn)
 * @returns {string} the sheet, with the generated faces appended
 */
function injectFallbackFonts(css, options) {
  const report = options.warn || logger.warn.bind(logger);
  const faces = [];
  const fallbacks = new Map();
  for (const [family, file] of vendoredFaces(css, fontLayers(options))) {
    const stack = fontStackNaming(css, family);
    if (!stack) continue;

    const system = firstKnownSystemFamily(stack, family);
    if (!system) {
      report(
        `@font-face ${family}: no metric-matched fallback, because the --omega-font-* stack that names it `
        + `("${stack.trim()}") reaches no family this build can measure, so the swap from the system `
        + 'font to it will still move the text\n'
        + '  the fix: name one of the common system families (Arial, Helvetica, Helvetica Neue, Georgia, '
        + 'Times New Roman, Verdana) in the stack behind the web family',
      );
      continue;
    }

    let metrics = null;
    try {
      metrics = readFontMetricsFile(file);
    } catch (error) {
      report(`@font-face ${family}: ${file} could not be measured (${error.message}), so it gets no metric-matched fallback`);
      continue;
    }

    faces.push(fallbackFace(family, system, metrics));
    fallbacks.set(family.toLowerCase(), `${family} Fallback`);
  }

  return faces.length === 0 ? css : nameFallbacksInStacks(css, fallbacks) + faces.join('');
}

/**
 * The vendored families of a sheet and the file to measure each one from: the
 * NORMAL face (an italic sets different widths), preferring the one that
 * covers basic latin, the subset body copy is written in. A face whose src
 * this build did not write is not a family this lane can cover.
 * @param {string} css - the compiled main bundle
 * @param {string[]} layers - the layer roots, in order
 * @returns {Map<string, string>} family name → font file on disk
 */
function vendoredFaces(css, layers) {
  const best = new Map();
  for (const [, body] of String(css).matchAll(FONT_FACE_BLOCK)) {
    const family = FONT_FACE_FAMILY.exec(body);
    const src = readSrcDescriptor(body);
    if (!family || src === null) continue;

    const style = FONT_FACE_STYLE.exec(body);
    if (style && style[1].trim().toLowerCase() !== 'normal') continue;

    const name = unquoteFamily(family[1]);
    const range = FONT_FACE_UNICODE_RANGE.exec(body);
    const rank = !range || coversBasicLatin(range[1]) ? 2 : 1;
    if ((best.get(name) || { rank: 0 }).rank >= rank) continue;

    const file = fontFileOnDisk(src, layers);
    if (file) best.set(name, { file, rank });
  }

  return new Map([...best].map(([name, { file }]) => [name, file]));
}

/**
 * The layer chain the FONT lanes walk: every asset layer, and behind each
 * consumer-local theme the packaged theme it SHADOWS. `@forward 'omega:theme'`
 * hands that theme the packaged `@font-face` rules, whose files live in the dir
 * it replaced: without the twin every one of those URLs is a 404.
 * @param {object} options - buildAssets options ({ layers, themeRoots, themesDir })
 * @returns {string[]} layer roots, in order
 */
function fontLayers(options) {
  return withShadowedTwins(options.layers || [], options);
}

/**
 * A layer list with the PACKAGED theme each consumer-local theme shadows
 * inserted directly behind it. A consumer theme wins its id whole, so the dir it
 * replaced is in no chain, and what it INHERITS from there (font files,
 * `_theme.js` behaviors) would resolve past it to base and be lost. The
 * consumer's own file still wins; a theme with a new id shadows nothing.
 * @param {string[]} roots - layer roots, in order
 * @param {object} options - { themeRoots, themesDir }
 * @returns {string[]} roots, each shadowing theme followed by its twin
 */
function withShadowedTwins(roots, options) {
  const themeRoots = options.themeRoots || [];
  const themesDir = options.themesDir;

  return roots.flatMap((layer) => {
    if (!themesDir || !themeRoots.includes(layer)) return [layer];
    // Already the packaged dir — nothing shadows it.
    if (isInside(themesDir, layer)) return [layer];
    const twin = path.join(themesDir, path.basename(layer));
    return fs.existsSync(twin) ? [layer, twin] : [layer];
  });
}

/**
 * The file behind a face's `src`, in the layer that ships it. Only the faces
 * THIS build writes can be measured: a `url(/assets/fonts/…)` is a layer's
 * `fonts/` file (first layer wins, as the copy lane resolves it), and anything
 * else (a CDN face, a data URI, a page-relative url) is out of reach.
 * @param {string} src - the src descriptor value
 * @param {string[]} layers - the layer roots, in order
 * @returns {string|null}
 */
function fontFileOnDisk(src, layers) {
  for (const [, doubleQuoted, singleQuoted, bare] of src.matchAll(FONT_SRC_URL)) {
    const url = (doubleQuoted ?? singleQuoted ?? bare).trim();
    if (!url.startsWith(FONTS_MOUNT)) continue;

    const rel = url.slice(FONTS_MOUNT.length).replace(/[?#].*$/, '');
    for (const layer of layers) {
      const file = path.join(layer, 'fonts', rel);
      if (fs.existsSync(file)) return file;
    }
  }

  return null;
}

/**
 * The first `--omega-font-*` stack that names a family: the theme's own
 * statement of what this face falls back to.
 * @param {string} css - the compiled main bundle
 * @param {string} family - the web family
 * @returns {string|null} the stack's value, null when no token names it
 */
function fontStackNaming(css, family) {
  for (const [, value] of String(css).matchAll(FONT_TOKEN_DECLARATION)) {
    if (value.split(',').some((entry) => unquoteFamily(entry) === family)) return value;
  }

  return null;
}

/**
 * The family a metric-matched face is built against: the first one AFTER the
 * web family in its own stack that the metrics table knows. `-apple-system`,
 * `ui-serif`, `roboto` and their kin are not measurable families, so they are
 * simply passed over. The name comes from the TABLE, so the generated
 * `local()` carries the family's canonical spelling whatever case the stack
 * happens to be written in (`georgia`).
 * @param {string} stack - the stack's value
 * @param {string} family - the web family
 * @returns {{name: string, metrics: object}|null}
 */
function firstKnownSystemFamily(stack, family) {
  const entries = stack.split(',').map((entry) => unquoteFamily(entry));
  const known = [];
  for (let i = entries.indexOf(family) + 1; i > 0 && i < entries.length; i += 1) {
    const metrics = systemFontMetrics(entries[i]);
    if (metrics) known.push(metrics);
  }
  if (!known.length) return null;

  // Every measured family in the stack becomes a local() source of the ONE face:
  // `local()` resolves only where that font is installed, and a face with no
  // source falls to an UNADJUSTED stack entry. The overrides are the first
  // family's; the others sit within about a percent, which moves nothing visible.
  return { name: known[0].family, metrics: known[0], names: known.map((entry) => entry.family) };
}

/**
 * The generated face. `size-adjust` is the width ratio; each vertical override
 * is the web face's own proportion divided by that ratio, because an override
 * is read against the already size-adjusted em. `descent-override` is a
 * non-negative percentage, so the sign the font stores is dropped here.
 * @param {string} family - the web family
 * @param {{name: string, metrics: object, names: string[]}} system - the fallback family, and every measured family the stack names after the web one
 * @param {object} metrics - the web family's metrics
 * @returns {string} one @font-face rule
 */
function fallbackFace(family, system, metrics) {
  const sizeAdjust = (metrics.avgCharWidth / metrics.unitsPerEm)
    / (system.metrics.avgCharWidth / system.metrics.unitsPerEm);
  const percent = (value) => `${(value * 100).toFixed(3)}%`;
  const override = (value) => percent(Math.abs(value / metrics.unitsPerEm) / sizeAdjust);

  const sources = system.names.map((name) => `local("${name}")`).join(',');

  return `@font-face{font-family:"${family} Fallback";src:${sources};`
    + `size-adjust:${percent(sizeAdjust)};ascent-override:${override(metrics.ascent)};`
    + `descent-override:${override(metrics.descent)};line-gap-override:${override(metrics.lineGap)}}`;
}

/**
 * Name each generated face in the stacks, immediately after its web family:
 * the fallback is what paints while the face loads, so it has to beat the
 * system tail. Idempotent: a stack that already names it is left alone.
 * @param {string} css - the compiled main bundle
 * @param {Map<string, string>} fallbacks - lowercased web family → fallback family
 * @returns {string}
 */
function nameFallbacksInStacks(css, fallbacks) {
  return css.replace(FONT_TOKEN_DECLARATION, (declaration, value) => {
    const entries = value.split(',');
    const names = entries.map((entry) => unquoteFamily(entry));
    const rewritten = [];
    for (let i = 0; i < entries.length; i += 1) {
      rewritten.push(entries[i]);
      const fallback = fallbacks.get(names[i].toLowerCase());
      if (!fallback || names.includes(fallback)) continue;

      // The neighbour's own spacing: a compiled sheet writes `a, b`, but a
      // consumer's stack may be written tight, and this edits in place.
      rewritten.push(`${/^\s*/.exec(entries[i + 1] ?? entries[i])[0]}"${fallback}"`);
    }

    return declaration.slice(0, declaration.length - value.length) + rewritten.join(',');
  });
}

/**
 * A family name as the stack means it: no quotes, no padding.
 * @param {string} name - one entry of a font stack, or a font-family descriptor
 * @returns {string}
 */
function unquoteFamily(name) {
  return name.trim().replace(/^['"]|['"]$/g, '').trim();
}

// The framework's own safelist: what no content scan can see (see purgeCss).
// It is the DEFAULT, not the whole truth: a brand's `targets.web.purgecss`
// safelist merges over it.
const PURGE_SAFELIST = { greedy: [/omega-/, /social-share-/], standard: ['collapse', 'collapsing', 'show', 'showing', 'fade'] };

/**
 * Compile one configured pattern-lane entry. `new RegExp`'s own throw names
 * neither the lane nor the pattern, so a typo in omega.json5 (an unclosed
 * character class) surfaced as an anonymous SyntaxError mid-build — this
 * attributes it to the exact config key that carries it.
 * @param {string|RegExp} pattern - one safelist entry
 * @param {string} lane - the safelist lane (deep/greedy/keyframes)
 * @returns {RegExp}
 * @throws {Error} naming targets.web.purgecss.safelist.<lane> and the pattern
 */
function toSafelistPattern(pattern, lane) {
  if (pattern instanceof RegExp) return pattern;
  try {
    return new RegExp(pattern);
  } catch (error) {
    throw new Error(
      `targets.web.purgecss.safelist.${lane}: "${pattern}" is not a valid regular expression `
      + `— ${error.message}`,
    );
  }
}

/**
 * Merge a config-supplied PurgeCSS safelist over the framework defaults.
 * Config is JSON5, so its patterns are STRINGS — the pattern lanes
 * (greedy/deep/keyframes) take RegExp, so strings become one there; `standard`
 * takes both. The array form is PurgeCSS's own shorthand for `standard`.
 * @param {object|Array} [configured] - targets.web.purgecss.safelist
 * @returns {object} a PurgeCSS safelist object
 */
function mergeSafelist(configured) {
  if (!configured) return PURGE_SAFELIST;
  const extra = Array.isArray(configured) ? { standard: configured } : configured;
  const merged = { ...PURGE_SAFELIST };
  for (const [lane, patterns] of Object.entries(extra)) {
    if (!Array.isArray(patterns) || !patterns.length) continue;
    const values = lane === 'standard'
      ? patterns
      : patterns.map((pattern) => toSafelistPattern(pattern, lane));
    merged[lane] = [...(merged[lane] || []), ...values];
  }
  return merged;
}

/**
 * PurgeCSS post-pass: strip unused selectors from the MAIN css bundle using
 * the rendered HTML AND the built JS as content.
 * @param {object} options
 * @param {string} options.outDir
 * @param {object} options.manifest - from buildAssets()
 * @param {object} [options.purgecss] - the resolved config's `purgecss` section
 *   (`targets.web.purgecss`): `{ safelist: { standard, deep, greedy, keyframes } }`
 * @returns {Promise<{ before: number, after: number }>}
 */
async function purgeCss(options) {
  const { PurgeCSS } = require('purgecss');
  const cssFile = path.join(options.outDir, options.manifest.css.main.slice(1));
  const before = fs.statSync(cssFile).size;

  const results = await new PurgeCSS().purge({
    // The built JS is content too: a client-rendered app's markup exists only
    // as strings in its bundle, so scanning HTML alone strips a consumer's own
    // classes at build time (they survive `omega dev`, which never purges).
    content: [path.join(options.outDir, '**/*.html'), path.join(options.outDir, '**/*.js')],
    css: [cssFile],
    // The content scan cannot see what JS stamps at runtime: the omega namespace and the
    // share buttons' platform classes (greedy), and Bootstrap's toggled transition classes
    // (standard). A brand adds its own through targets.web.purgecss.safelist.
    safelist: mergeSafelist(options.purgecss && options.purgecss.safelist),
  });

  fs.writeFileSync(cssFile, results[0].css);
  return { before, after: Buffer.byteLength(results[0].css) };
}

// The FIRST-PAINT template set: the markup a visitor sees before scrolling, per
// layer root. The subset is chosen by MARKUP, never by a hand-kept selector
// list, so a theme or a consumer override gets its OWN nav and hero rules
// inlined, and no class they render waits for the deferred sheet.
const CRITICAL_TEMPLATES = [
  path.join('_layouts', 'core', 'root.html'),
  // `cover` is the frame of a page with no nav, such as the sign-in pages
  path.join('_layouts', '**', 'core', '{base,cover}.html'),
  path.join('_includes', '**', 'sections', 'nav.html'),
  path.join('_includes', 'global', 'sections', 'app-topbar.html'),
  path.join('_includes', 'global', 'sections', 'app-sidebar.html'),
  path.join('_sections', '**', 'hero', 'section.html'),
  // The shared masthead cluster: about, contact, pricing, download and every
  // document page compose their opening band's copy through it
  path.join('_components', 'heading', 'masthead', 'component.html'),
];

// Every band a template stamps `data-omega-first-paint`, so an opted-in band is
// never listed above by hand. Only the band's own markup feeds the extractor: a
// whole page layout would drag its below-the-fold css into the inline block.
// Without its sizing in the block, a headline paints at the UA size and jumps.
const FIRST_PAINT_BAND_GLOB = path.join('{_layouts,_sections,_components,_includes}', '**', '*.html');
const FIRST_PAINT_BAND_REGEX = /<section\b[^>]*\bdata-omega-first-paint\b[^>]*>[\s\S]*?<\/section>/g;

/**
 * The first-paint band chunks across the template roots, as PurgeCSS raw content.
 * @param {string[]} roots
 * @returns {Array<{ raw: string, extension: string }>}
 */
function firstPaintBands(roots) {
  return roots.flatMap((root) => fs.globSync(FIRST_PAINT_BAND_GLOB, { cwd: root }).flatMap((rel) => {
    const source = fs.readFileSync(path.join(root, rel), 'utf8');
    return [...source.matchAll(FIRST_PAINT_BAND_REGEX)].map((match) => ({ raw: match[0], extension: 'html' }));
  }));
}

// Both marks a page can end up with, as PurgeCSS raw content: the visitor picks the
// mode, so no template holds one. Content, never a safelist: a rule for one mode is
// then kept only when the part it paints is first paint too, however a theme writes it.
const LOOK_STAMPS = { raw: '<html data-bs-theme="dark"><html data-bs-theme="light">', extension: 'html' };

// The inline block's byte budget: just above the heaviest packaged theme with the
// rules of both modes in it, which gzips to about one initial congestion window, so it
// arrives WITH the HTML. Over budget the build warns and still ships it: a heavier
// theme is that theme's call, not a reason to fail a consumer's build.
const CRITICAL_MAX_BYTES = 84 * 1024;

// A page or layout sheet at or under this size ships INLINE instead of as a
// link: a link costs a ROUND TRIP behind the HTML and the font preloads whatever
// it weighs. 8 KB is the crossover; above it the document pays for bytes every
// page repeats.
const INLINE_MAX_BYTES = 8 * 1024;

/**
 * Make a stylesheet safe to print inside a <style> block: `</style` inside a
 * string literal (a `content:` value, an unencoded SVG data URI) would end the
 * block early and dump the rest of the sheet into the document as markup.
 * The css escape for `/` is legal exactly there, and the sequence cannot
 * appear anywhere else in a stylesheet. One home for the rule: the critical
 * block and the inlined page and layout sheets both print raw.
 *
 * @param {string} css
 * @returns {string}
 */
function escapeStyleText(css) {
  return css.replace(/<\/(style)/gi, '<\\/$1');
}

/**
 * Extract the first-paint subset of the compiled main bundle: the
 * block `head.html` inlines so the full sheet can load deferred. Same
 * extractor as the site-wide pass, pointed at the first-paint templates
 * instead of the rendered site.
 * @param {object} options
 * @param {string} options.css - the compiled main bundle (base path applied)
 * @param {string[]} options.roots - template roots (consumer dir + layer roots)
 * @param {function} [options.warn] - warning sink (default the devkit logger)
 * @returns {Promise<string>} the critical css ('' when no template matched)
 */
async function extractCriticalCss(options) {
  const { PurgeCSS } = require('purgecss');
  const content = [
    ...options.roots.flatMap((root) => CRITICAL_TEMPLATES.map((rel) => path.join(root, rel))),
    ...firstPaintBands(options.roots),
    LOOK_STAMPS,
  ];
  const results = await new PurgeCSS().purge({
    content,
    css: [{ raw: options.css, name: 'main.css' }],
    // Every @font-face stays: the kept rules name their family through
    // `var(--omega-font-*)`, which PurgeCSS cannot follow, so `fontFace: true`
    // would prune them all and leave the preloaded faces undeclared until the
    // deferred sheet lands.
    fontFace: false,
    keyframes: true,
    // First-paint rules the markup scan cannot reach: the collapsed mobile menu,
    // the reveal lane's hidden start state (docs/shared/theming.md), the skip
    // link, and the canvas a module creates. Never the greedy `omega-` lane: it
    // would pull every section's styles into the inline block.
    safelist: {
      standard: PURGE_SAFELIST.standard,
      greedy: [/data-omega-(motion|reveal|inview)/, /visually-hidden-focusable/, /omega-dotfield__canvas/],
    },
  });

  const css = escapeStyleText(results[0].css);
  if (Buffer.byteLength(css) > CRITICAL_MAX_BYTES) {
    const warn = options.warn || logger.warn.bind(logger);
    warn(`critical css is ${Buffer.byteLength(css)} bytes, over the ${CRITICAL_MAX_BYTES}-byte budget: `
      + 'the inlined block now costs more than the request it defers');
  }

  return css;
}

/**
 * Sass importer synthesizing `omega:sections`: a generated @use list over every
 * section, component and hero sheet, so core main.scss pulls the whole library
 * with ONE line and PurgeCSS trims what a site never renders. An empty library
 * is an empty module, so the @use is always safe.
 * @param {Array<{scss: string|null}>} sectionAssets - collectSectionAssets output
 *   plus collectHeroAnimations', one shape
 * @returns {object}
 */
function sectionsImporter(sectionAssets) {
  const { pathToFileURL } = require('node:url');
  return {
    canonicalize(url) {
      return url === 'omega:sections' ? new URL(url) : null;
    },
    load() {
      const contents = sectionAssets
        .filter((entry) => entry.scss)
        .map((entry, i) => `@use ${JSON.stringify(pathToFileURL(entry.scss).href)} as omega-section-${i};`)
        .join('\n');
      return { contents, syntax: 'scss' };
    },
  };
}

/**
 * Sass FileImporter resolving `omega:<name>` through the ordered layer roots:
 * the first layer holding _<name>.scss or <name>.scss, at its root or under
 * css/, wins. The requesting file itself is skipped, so a consumer main.scss can
 * `@use 'omega:main' with (…)` to extend the main bundle from the layers below.
 * @param {string[]} layers - layer roots
 * @returns {object}
 */
function layeredFileImporter(layers) {
  const { pathToFileURL, fileURLToPath } = require('node:url');
  return {
    findFileUrl(url, context) {
      if (!url.startsWith('omega:')) return null;
      const name = url.slice('omega:'.length);
      const containing = context && context.containingUrl ? fileURLToPath(context.containingUrl) : null;
      for (const root of layers) {
        for (const candidate of [path.join(root, name), path.join(root, 'css', name)]) {
          const dir = path.dirname(candidate);
          const base = path.basename(candidate);
          for (const file of [path.join(dir, `_${base}.scss`), path.join(dir, `${base}.scss`)]) {
            if (!fs.existsSync(file)) continue;
            if (containing && path.resolve(file) === path.resolve(containing)) continue;
            return pathToFileURL(file);
          }
        }
      }
      return null;
    },
  };
}

module.exports = { buildAssets, purgeCss, resolvePageAsset, isPageEntry, firstPaintFontFaces, layeredFileImporter, sectionsImporter };
