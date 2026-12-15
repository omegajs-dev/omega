/**
 * The Eleventy engine core of @omega.js/web: layered themes (virtual templates
 * / symlink farm), template-kit registration on Eleventy's own LiquidJS
 * instance, frontmatter Liquid rendering, the `resolved` data alias
 * (page.resolved equivalent — native data cascade), Jekyll conventions (dated
 * post filenames, permalink normalization), blog collections + taxonomy, and
 * default pages as virtual templates suppressed by same-URL consumer files.
 */
const fs = require('node:fs');
const path = require('node:path');
const JSON5 = require('json5');
const yaml = require('js-yaml');
const markdownIt = require('markdown-it');
const { registerLiquid } = require('@omega.js/template-kit/register-liquid');
const { filters: { CACHE_TIMESTAMP }, jekyllCompat: { jekyllFilter } } = require('@omega.js/template-kit');
const { toSiteGlobal } = require('@omega.js/config/site-global');
const { clientConfig } = require('@omega.js/config');
const Logger = require('@omega.js/devkit/logger');
const reads = require('@omega.js/devkit/reads');
const { KEYLESS_STAMP } = require('@omega.js/devkit/license');
const buildJsonKit = require('@omega.js/devkit/build-json');
const { createFrontmatterResolver } = require('./frontmatter-liquid.js');
const { collectLayered, resolveThemeLayers } = require('./layers.js');
const { applyMarkdownImages } = require('./markdown-images.js');
const { permalinkOf } = require('./consumer-scan.js');
const { pageUrlFromPath } = require('./page-url.js');
const { createDecisions } = require('./decisions.js');
const { registerVirtualLayouts, composeSymlinkFarm } = require('./layouts.js');
const { registerSectionTags, buildSectionLibrary } = require('./sections.js');
const { watchHeroAnimations, HERO_DIR } = require('./hero-animations.js');
const { registerCollections, BUILT_IN_COLLECTIONS } = require('./collections.js');
const { applyCollectionLimits } = require('./limit-collections.js');
const { readCollections, collectionPages, applyDocumentData } = require('./dynamic-pages.js');
const { readSocials, socialPages } = require('./social-pages.js');
const { readTargetShortlinks, targetShortlinkPages } = require('./target-shortlinks.js');
const { pageAssets, layoutAssets, modulePreloads } = require('./page-assets.js');
const { resolvePathPrefix, prefixHtml } = require('./path-prefix.js');
const { SAMPLE_SETS, resolveAnchor, generateSampleSet } = require('./sample-content.js');
const { composePricing } = require('./pricing.js');
const { composeBrandTokens } = require('@omega.js/devkit/brand-tokens');
const { resolveFontAwesomeRoots, createIconLoader } = require('@omega.js/devkit/icons');
const { inlineIcons } = require('./inline-icons.js');
const { getEnvironment, setEnvironment } = require('@omega.js/config/environment');
const { registerHeadGlobals } = require('./head-globals.js');
const { PATHS } = require('./paths.js');
const {
  CONFIG_SECTIONS, DEAD_SITE_SECTIONS, SITE_FACT_KEYS, RANDOM_ID_ASSIGN_IDIOM,
  templateReads, randomIdReads, assignsRandomId,
} = require('./config-sections.js');

const logger = new Logger('engine');

// Data-cascade keys that are engine machinery, not page/layout data — everything
// else IS the resolved page data (the cascade already deep-merged layout
// defaults under page frontmatter, which is exactly what inject-properties.rb
// computed as page.resolved).
const RESOLVED_OMIT = new Set([
  'collections', 'content', 'page', 'eleventy', 'pkg', 'eleventyComputed',
  'resolved', 'permalink', 'layout', 'tags', 'pagination', 'site', 'assetManifest',
  'paginator', 'pageAssets', 'layoutAssets', 'modulePreloads', 'jekyll', 'sectionLibrary',
]);

// Build-fact keys that do NOT seed `resolved`: bulk/runtime values templates read
// via site.* directly. Every SITE COLLECTION joins them per build (SITE_COLLECTIONS
// below), since seeding those arrays would make every page's resolved walk every
// post doc.
const RESOLVED_SITE_EXCLUDE = new Set(['data', 'omega', 'time']);

// Consumer PAGE frontmatter is meta-only: the guard below STRIPS any other key with a
// warning, and THROWS on a config section spelled bare. `config` holds the omega.json5
// sections a page overrides; `translation` is the one section name allowed bare, for its
// `include` key alone. Every key here is documented in docs/web/frontmatter.md.
const PAGE_FRONTMATTER_ALLOW = new Set([
  'config', 'meta',
  'schema', 'redirect', 'catalog', 'translation', 'templateEngineOverride', 'eleventyExcludeFromCollections',
]);

// The ONE key a page may write under the bare `translation:` above.
const PAGE_TRANSLATION_KEYS = new Set(['include']);

// Deep merge shared with the section tag's defaults ← data ← args chain —
// one semantics for both override lanes (see src/merge.js).
const { deepMerge } = require('./merge.js');

// Dev surfaces never ship: a production build emits no page under /test, the
// framework's or a consumer's. The boundary is a path SEGMENT, not a bare prefix:
// /testimonials is brand content.
const DEV_ONLY_URL_RE = /^\/test(\/|\.|$)/;

/**
 * The first dead config read in a CONFIG VALUE, which the per-template census
 * cannot see: `targets.web.tagline: "Agency - {{ site.brand.name }}"` lives in
 * omega.json5 and renders the brand name EMPTY. Same census, same section list; the
 * address is a config key path instead of a file and line.
 * @param {*} node - a config value (walked recursively)
 * @param {string[]} [trail] - the key path to this node
 * @returns {{ path: string, read: object }|null}
 */
function deadConfigValueRead(node, trail = []) {
  if (typeof node === 'string') {
    const read = templateReads(node).find((entry) => entry.root === 'site' && DEAD_SITE_SECTIONS.has(entry.key));
    return read ? { path: trail.join('.'), read } : null;
  }
  if (!node || typeof node !== 'object') return null;
  for (const [key, value] of Object.entries(node)) {
    const found = deadConfigValueRead(value, [...trail, key]);
    if (found) return found;
  }
  return null;
}

/**
 * Configure an Eleventy instance as an OMEGA web engine.
 * @param {object} eleventyConfig
 * @param {object} options - required: `consumerDir` (the Eleventy input dir) and `siteData` (the resolved omega config).
 *   Layers: `themesDir`, `coreDir`, `defaultsDir` (default: the packaged ones), `activeTheme` (default: siteData.theme.id),
 *   `layoutMode` ('virtual' by default, or 'farm' with its `farmDir`). Build facts: `assetManifest` (from the asset build),
 *   `version` and `packageName` (the website target's own), `license` (default: the keyless stamp), `pathPrefix` (default:
 *   the domain root), `sampleAnchor` (YYYY-MM-DD, default: OMEGA_SAMPLE_ANCHOR, then today). `dev` (an object or a
 *   function, `omega dev` only) is the live dev map: its presence makes this a dev run rather than a build. `env` is the
 *   environment object all of it reads (default: process.env), and `environment` the name written to it first.
 * @returns {object} internals exposed for tests ({ site, layers, frontmatter })
 */
function configureOmega(eleventyConfig, options) {
  // The capture scope: every config-time read below goes through @omega.js/devkit/reads,
  // which records the dir it touched, and `omega dev` (src/commands/dev.js) watches the
  // recorded union for config resets. So a read that skips it is never watched.
  reads.openScope({ consumerDir: options.consumerDir });
  try {
    return buildConfig(eleventyConfig, options);
  } finally {
    // In a FINALLY because a config build that throws (a bad section.json5, a broken
    // omega.json5) must still register what it read: those dirs are where the fix
    // lands, and unregistered they need a restart to be seen.
    reads.closeScope();
  }
}

/**
 * The config build itself — everything between opening and closing the capture
 * scope (configureOmega above owns that lifecycle).
 * @param {object} eleventyConfig
 * @param {object} options - configureOmega's options
 * @returns {object} internals exposed for tests ({ site, layers, frontmatter })
 */
function buildConfig(eleventyConfig, options) {
  // The environment: read ONCE, from the one module every OMEGA target answers
  // with. A caller that threads the verb's own word (`omega build` names
  // production) sets the one input with it, on the `env` it handed over; inside a
  // build, buildSite already did, and this reads the same answer.
  const environment = options.environment ? setEnvironment(options.environment, { env: options.env }) : getEnvironment({ env: options.env });
  const themesDir = options.themesDir || PATHS.themes;
  const coreDir = options.coreDir || PATHS.core;
  const defaultsDir = options.defaultsDir || PATHS.defaults;
  // The packaged defaults tree is a config-time input WHOLE: probing the root records
  // it as ONE dependency, so a defaults reader added later is watched whether or not
  // it reads through a dir this build touched.
  reads.dirExists(defaultsDir);
  // The two namespaces: `config` is the brand's omega.json5 for this target, which every
  // template reads through `resolved.config.*`; `site` is BUILD FACTS. The curated
  // targets view is the one build fact toSiteGlobal derives, so it goes across.
  // src/config-sections.js names both sets.
  const config = toSiteGlobal(options.siteData);
  const site = {
    targets: config.targets,
    // WHICH target this build IS: a brand can run several websites, so a page that names
    // its own site (the admin post editor) reads this. A caller that resolved no name
    // states null rather than guessing `web`, and the backend's one-web-target default
    // then applies.
    target: { name: (config.target && config.target.name) || null, type: 'web' },
  };
  delete config.targets;
  delete config.target;

  // The config-VALUE half of the read guard, before anything reads one: a dead read here
  // is ONE key in omega.json5, and it silently drains the brand name out of every page's
  // <title>. It runs after the deletes above: targets are a build fact, no config value.
  const deadValue = deadConfigValueRead(config);
  if (deadValue) {
    throw new Error(
      `[@omega.js/web:engine] config \`${deadValue.path}\` reads \`${deadValue.read.expression}\` — the brand config left `
      + `the \`site\` global, which is BUILD FACTS only (${SITE_FACT_KEYS.join(', ')}, plus the collections `
      + `targets.web.collections declares). Spell it `
      + `\`${deadValue.read.expression.replace(/^site\./, 'resolved.config.')}\` in omega.json5. `
      + 'Run `npx omega migrate --target=<name> --execute` at the brand root to rewrite it (docs/web/index.md).',
    );
  }

  const activeTheme = options.activeTheme || (config.theme && config.theme.id) || 'classy';
  const layoutMode = options.layoutMode || 'virtual';

  // Reflect the active theme into the config templates render against
  config.theme = { ...(config.theme || {}), id: activeTheme };

  // ---- The brand's own collections, validated HERE, before anything reads them, so a
  // bad entry fails the config build instead of quietly generating nothing. Built-ins
  // plus these are the whole roster: tagging, permalinks, dev sampling and the
  // generated pages below all read this one list.
  const dynamicCollections = readCollections(config.collections);
  const allCollections = [...BUILT_IN_COLLECTIONS, ...dynamicCollections];

  // ---- No runtime composition: the page bakes the browser subset of the resolved config
  // whole (OMEGA_BUILD_JSON below) and @omega.js/client maps it onto its own contract.
  // A bridge here is a second home for a value the browser already has.

  // Pricing view-model (C2): payment.products is the ONLY plan source — the
  // seed surfaces as resolved.pricing (cascade still lets consumer frontmatter
  // override presentation). A composed VIEW of the config, not config itself,
  // so it rides the build-fact global. null = honest empty state.
  site.pricing = composePricing(config.payment, config.features);

  // Brand accent ramp (C3/D6): brand.color → the --omega-accent-* family,
  // emitted by head.html after the CSS bundles. null (no/invalid color) =
  // the token sheet's neutral placeholder stands.
  site.brandTokens = composeBrandTokens(config.brand?.color);

  // The license verdict, the production build's one deploy-time check: its `attribution`
  // decides the footer's "Powered by omegajs.dev" block. Nothing handed in (dev, a test,
  // any lane that runs no check) is the keyless stamp.
  site.license = options.license || KEYLESS_STAMP;

  // ---- Theme layer chain: active theme → base → core
  // (consumer-local themes/<id> beats the packaged theme — C3 tier 2)
  const themeLayers = resolveThemeLayers({ activeTheme, consumerDir: options.consumerDir, themesDir });
  const layers = [...themeLayers, coreDir];

  // ---- LiquidJS: Jekyll include syntax + layered include roots, consumer _includes
  // first. timezoneOffset 0: filename dates are UTC midnights. EXISTING dirs only:
  // LiquidJS probes every root per include lookup, and a nonexistent root costs
  // about a second over the corpus.
  const includeRoots = [path.join(options.consumerDir, '_includes'), ...layers.map((layer) => path.join(layer, '_includes'))]
    .filter((dir) => reads.dirExists(dir));
  eleventyConfig.setLiquidOptions({
    jekyllInclude: true,
    root: includeRoots,
    timezoneOffset: 0,
    // Parsed-template cache for includes: without it LiquidJS re-reads and
    // re-parses every {% include %} on every render, the corpus bottleneck.
    // Keyed by resolved file path, so theme switches (a different winning path)
    // stay correct.
    cache: true,
  });

  // ---- Jekyll site-data emulation: every .json under a layered include root lands
  // at site.data._includes.<path>, higher layers win (the admin sidebar reads
  // site.data._includes.admin.sections.sidebar).
  const dataIncludes = {};
  for (const root of [...includeRoots].reverse()) {
    for (const entry of reads.readdir(root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const rel = path.relative(root, path.join(entry.parentPath, entry.name));
      const segments = rel.replace(/\.json$/, '').split(path.sep);
      let node = dataIncludes;
      for (const segment of segments.slice(0, -1)) node = node[segment] = node[segment] || {};
      try {
        // JSON5 — the packaged section files (nav/footer/sidebar) use
        // unquoted keys, comments, and trailing commas
        node[segments[segments.length - 1]] = JSON5.parse(reads.read(path.join(root, rel)));
      } catch { /* malformed data file — leave the slot empty */ }
    }
  }
  site.data = { ...(config.data || {}), _includes: dataIncludes };


  // ---- template-kit on Eleventy's own Liquid instance. This markdown-it backs
  // template-kit's `markdown` filter; Eleventy keeps its own for .md templates. BOTH get
  // the image renderer and the typographer, so markdown is the same markup wherever it
  // renders. The typographer is a hard default, no consumer knob (docs/web/index.md).
  const md = markdownIt({ html: true, typographer: true });
  applyMarkdownImages(md);
  eleventyConfig.amendLibrary('md', (mdLib) => {
    mdLib.set({ typographer: true });
    applyMarkdownImages(mdLib);
  });
  const collectionsHolder = new Map();

  // site.<name> is a Jekyll site collection, the built-ins and the brand's own alike,
  // flattened to Jekyll doc shape. Real arrays, MUTATED in place and never reassigned:
  // Eleventy captures the site object into its data cascade before collections compute,
  // so a replaced array (or a lazy getter) is invisible to templates.
  const SITE_COLLECTIONS = allCollections.map((collection) => collection.name);
  for (const name of SITE_COLLECTIONS) site[name] = [];
  // A collection array is a build fact templates read off `site` directly,
  // never a `resolved` key — the brand's own on exactly the built-ins' terms.
  const resolvedSiteExclude = new Set([...RESOLVED_SITE_EXCLUDE, ...SITE_COLLECTIONS]);
  const holderSet = collectionsHolder.set.bind(collectionsHolder);
  collectionsHolder.set = (name, docs) => {
    if (SITE_COLLECTIONS.includes(name)) {
      site[name].length = 0;
      // ONE flattener for both lanes: `jekyllDoc` gives a site doc the same lazy
      // `content` the paginator's docs carry, so `post.content` reads the real body.
      // id rides along inside it: layouts pass member.id/post.id to the
      // omega_member/omega_post tags.
      site[name].push(...docs.map((doc) => jekyllDoc(doc)));
    }
    return holderSet(name, docs);
  };

  // Icon roots: the curated core set wins, then the brand's own Font Awesome set
  // (a Pro npm install or the OMEGA_FONTAWESOME_ROOT dir), then the free npm set as
  // the always-present floor. The richest metadata resolves legacy aliases
  // (search → magnifying-glass).
  const fa = resolveFontAwesomeRoots({ env: options.env });

  // The resolved library with meta — the showcase/docs data source (spec §9).
  // Registered unconditionally (deterministic data model, ~20 json5 reads);
  // only the PAGES consuming it are development-gated below.
  eleventyConfig.addGlobalData('sectionLibrary', buildSectionLibrary({
    baseDirs: [options.consumerDir, ...themeLayers],
    consumerDir: options.consumerDir,
  }));

  // The hero animation folders: probed through the captured-read helper so a
  // `_hero/` dir appearing mid-session resets the config. The tag registered below
  // reads them at render time, which is why the probe has to be its own line here.
  watchHeroAnimations([options.consumerDir, ...themeLayers]);

  eleventyConfig.amendLibrary('liquid', (engine) => {
    // The section/component library tags resolve consumer-local → active theme → base
    // (docs/web/omega-sections-spec.md). `{% hero_animation %}` comes with them: section
    // markup is context-free by contract, so a TAG is how that folder's markup reaches
    // the section at all.
    registerSectionTags(engine, { baseDirs: [options.consumerDir, ...themeLayers] });
    registerLiquid(engine, {
      // template-kit's `site` slot is the CONFIG it reads (url, baseurl,
      // icons.style, translation) — `omega_relative_url`/`omega_absolute_url` and every
      // tag's ctx.site.config. The build-fact global is not its business.
      site: config,
      getCollection: (name) => collectionsHolder.get(name) || [],
      getCollectionNames: () => [...collectionsHolder.keys()],
      fileExists: (file) => fs.existsSync(path.join(options.consumerDir, file)),
      markdown: (content) => md.render(content),
      logos: { dir: path.join(coreDir, 'logos') },
    });
  });

  // Eleventy's universal `slugify` OUTRANKS the filters amendLibrary registers,
  // so it would silently answer the retired name with its own slug rule. The
  // name is claimed back as template-kit's thrower (use `omega_slugify`) in a
  // PLUGIN: this config callback runs BEFORE Eleventy's defaults, plugins after.
  eleventyConfig.addPlugin((config) => config.addFilter('slugify', jekyllFilter('slugify')));

  // ---- Layered layouts (zero copying), virtual templates or symlink farm: consumer-local
  // _layouts → active theme → base → core. The farm must live OUTSIDE the input dir:
  // inside it, Eleventy processes the symlinked layouts as content templates (and
  // `../`-relative inputs defeat ignore globs).
  const layoutMap = collectLayered([
    path.join(options.consumerDir, '_layouts'),
    ...themeLayers.map((layer) => path.join(layer, '_layouts')),
    path.join(coreDir, '_layouts'),
  ]);
  // Consumer _layouts live INSIDE the input dir: without an ignore, Eleventy processes
  // them as content templates (each writing to /index.html). It matches ignores against
  // CWD-RELATIVE paths, so the glob is built the same way; the bare `**/` form covers
  // cwd-contained inputs.
  eleventyConfig.ignores.add('**/_layouts/**');
  eleventyConfig.ignores.add(path.join(path.relative(process.cwd(), options.consumerDir), '_layouts', '**'));
  // Consumer-local section/component/hero-animation folders are template
  // machinery too: without the ignore, Eleventy would emit every section.html
  // (and every `_hero/<name>/index.html`) as content.
  for (const machineryDir of ['_sections', '_components', HERO_DIR]) {
    eleventyConfig.ignores.add(`**/${machineryDir}/**`);
    eleventyConfig.ignores.add(path.join(path.relative(process.cwd(), options.consumerDir), machineryDir, '**'));
  }
  // A tier-2 theme lives INSIDE the input dir (`<src>/themes/<id>/`), and everything
  // under it is LAYER SOURCE, never content: unignored, a local theme's include override
  // fails the build on a duplicate permalink, even a theme that is not active. The whole
  // namespace is ignored, since pages live in `pages/`.
  eleventyConfig.ignores.add(path.join(path.relative(process.cwd(), options.consumerDir), 'themes', '**'));
  // The cwd-relative twin, kept to the machinery families rather than the whole
  // namespace: unanchored, `**/themes/**` would also swallow a brand's own page
  // at `pages/themes/…`, and no page is ever called `_includes`.
  for (const machineryDir of ['_includes', '_layouts', '_sections', '_components', HERO_DIR]) {
    eleventyConfig.ignores.add(`**/themes/*/${machineryDir}/**`);
  }
  if (layoutMode === 'farm') {
    composeSymlinkFarm(layoutMap, options.farmDir);
    eleventyConfig.setIncludesDirectory(path.relative(options.consumerDir, options.farmDir));
  } else {
    registerVirtualLayouts(eleventyConfig, layoutMap);
  }

  // The layout CHAIN behind a page, for the layout-keyed asset lane: `data.layout` stays
  // the page's OWN declaration, so the chain is walked here from the same layered map
  // the render resolves through. The one frontmatter fence serves this parser and the
  // page's own further down.
  const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---/;
  const layoutFiles = new Map();
  for (const [rel, abs] of layoutMap) layoutFiles.set(rel.replace(/\.[^.]+$/, '').split(path.sep).join('/'), abs);
  const layoutParent = new Map();
  const parentOf = (name) => {
    if (layoutParent.has(name)) return layoutParent.get(name);
    let parent = null;
    const file = layoutFiles.get(name);
    if (file) {
      const match = (reads.read(file) || '').match(FRONTMATTER_RE);
      try {
        const own = match ? yaml.load(match[1]) : null;
        if (own && typeof own.layout === 'string') parent = own.layout;
      } catch { /* exotic frontmatter — the chain simply ends here */ }
    }
    layoutParent.set(name, parent);
    return parent;
  };
  // Outermost FIRST (the root layout, then each layout that renders inside it),
  // so assets load general → specific exactly as the layer chain does.
  const layoutChain = (layout) => {
    const chain = [];
    let name = typeof layout === 'string' ? layout : null;
    while (name && !chain.includes(name)) {
      chain.unshift(name);
      name = parentOf(name);
    }
    return chain;
  };

  // ---- Frontmatter Liquid + collection tagging
  const frontmatter = createFrontmatterResolver({ site });
  // The page's pagination ALIAS: a frontmatter value naming it is per-page BY DEFINITION,
  // so it defers to the `resolved` pass like a `resolved.`/`page.` ref, where the alias
  // binding exists. Rendered earlier it caches empty, and every generated page ships the
  // same nameless title.
  const aliasRoots = (data) => {
    const alias = data.pagination && data.pagination.alias;
    return alias ? new Set([alias]) : undefined;
  };
  // The alias BINDING, for the two passes that render with a per-page scope.
  const aliasScope = (data) => {
    const alias = data.pagination && data.pagination.alias;
    return alias ? { [alias]: data[alias] } : undefined;
  };
  // The template's OWN frontmatter, re-parsed from the source file: no Eleventy hook sees
  // template data apart from the merged cascade. The meta-only PAGE guard and the
  // collections repair in `resolved` read it. Values are raw (renderData liquifies them),
  // and a virtual template or any parse failure keeps pure cascade behavior.
  const pageOwnData = new Map();
  const pageOwnSource = new Map();
  const readOwnSource = (inputPath) => {
    if (pageOwnSource.has(inputPath)) return pageOwnSource.get(inputPath);
    let source = null;
    try {
      source = fs.readFileSync(path.resolve(inputPath), 'utf8');
    } catch { /* virtual template — there is no file behind it */ }
    pageOwnSource.set(inputPath, source);
    return source;
  };
  const readOwnFrontmatter = (inputPath) => {
    if (pageOwnData.has(inputPath)) return pageOwnData.get(inputPath);
    let own = null;
    try {
      const match = (readOwnSource(inputPath) || '').match(FRONTMATTER_RE);
      const parsed = match ? yaml.load(match[1]) : null;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        own = {};
        for (const key of Object.keys(parsed)) {
          if (!RESOLVED_OMIT.has(key)) own[key] = parsed[key];
        }
      }
    } catch { /* virtual template or exotic frontmatter — cascade behavior stands */ }
    pageOwnData.set(inputPath, own);
    return own;
  };

  // The template's own SIDECAR data file (docs/web/frontmatter.md), re-read because
  // Eleventy's cascade CONCATS a sidecar array onto the layout default; `resolved`
  // re-applies it with OUR deepMerge, where arrays replace. The order is Eleventy's own
  // merge order. `.mjs` is async-only, so it keeps pure cascade behavior.
  const SIDECAR_EXTENSIONS = ['.js', '.cjs', '.json'];
  const pageSidecarData = new Map();
  const sidecarPath = (inputPath, extension) => {
    const file = path.resolve(inputPath);
    return path.join(path.dirname(file), `${path.basename(file, path.extname(file))}.11tydata${extension}`);
  };
  // A module sidecar is `require`d, so its exports outlive a config reset —
  // busting the entry keeps a dev edit from serving the boot-time value.
  const readSidecarFile = (file) => {
    if (!file.endsWith('.json')) {
      delete require.cache[require.resolve(file)];
      const loaded = require(file);
      return typeof loaded === 'function' ? loaded() : loaded;
    }
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  };
  const readSidecarData = (inputPath) => {
    if (pageSidecarData.has(inputPath)) return pageSidecarData.get(inputPath);
    let sidecar = null;
    for (const extension of SIDECAR_EXTENSIONS) {
      try {
        const parsed = readSidecarFile(sidecarPath(inputPath, extension));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          sidecar = sidecar || {};
          for (const key of Object.keys(parsed)) {
            if (!RESOLVED_OMIT.has(key)) sidecar[key] = deepMerge(sidecar[key], parsed[key]);
          }
        }
      } catch { /* no sidecar at this extension, or a malformed one — cascade behavior stands */ }
    }
    pageSidecarData.set(inputPath, sidecar);
    return sidecar;
  };

  // Is a frontmatter key a CONFIG section? Every section the schema declares for a web
  // build, plus whatever this brand's own omega.json5 carries. The SAME question decides
  // both directions of the namespace rule: a section spelled bare is an error, and so is
  // a key under `config:` that is not one.
  const isConfigSection = (key) => CONFIG_SECTIONS.has(key) || Object.hasOwn(config, key);

  // The READ half of the same seam: a config read off `site` renders an EMPTY string, so
  // the first one in a file stops the build (docs/web/index.md). The list is the schema's
  // plus `meta`, never `isConfigSection`'s widening: that flags `{{ site.url }}`, and a
  // read guard's false positive is a build a brand cannot fix.
  const configReadsIn = (source) => templateReads(source)
    .filter((read) => read.root === 'site' && DEAD_SITE_SECTIONS.has(read.key));

  eleventyConfig.addPreprocessor('omega-frontmatter', 'md,html,liquid', (data) => {
    const inputPath = data.page.inputPath;
    const ownSource = readOwnSource(inputPath) || '';

    // The OTHER dead read the census owns: a bare `random_id`, a global OMEGA does not
    // have, so every id it scopes collides. A WARNING, not a throw, unlike the config
    // reads: it is an ordinary variable name, so a layout or an include may
    // legitimately assign it for this page.
    if (!assignsRandomId(ownSource)) {
      const leftover = randomIdReads(ownSource);
      if (leftover.length) {
        logger.warn(
          `${inputPath}:${leftover[0].line}: reads a bare \`random_id\` — there is no per-render global, so it renders `
          + `EMPTY and every id built from it collides. Assign it first: \`${RANDOM_ID_ASSIGN_IDIOM}\`. `
          + 'Run `npx omega migrate --target=<name> --execute` at the brand root to write it (docs/web/index.md).',
        );
      }
    }

    // The dead-read guard, over every template with a FILE behind it: a page, a
    // collection document, a consumer's own anything. Virtual templates (blueprints,
    // the showcase, sample content) have no source to read, and the static lane
    // already covers those surfaces.
    const deadReads = configReadsIn(ownSource);
    if (deadReads.length) {
      const first = deadReads[0];
      throw new Error(
        `[@omega.js/web:engine] ${inputPath}:${first.line}: reads \`${first.expression}\` — the brand config left the `
        + `\`site\` global, which is BUILD FACTS only (${SITE_FACT_KEYS.join(', ')}, plus the collections `
        + `targets.web.collections declares). Spell it `
        + `\`${first.expression.replace(/^site\./, 'resolved.config.')}\``
        + `${deadReads.length > 1 ? ` (and ${deadReads.length - 1} more in this file)` : ''}. `
        + 'Run `npx omega migrate --target=<name> --execute` at the brand root to rewrite them (docs/web/index.md).',
      );
    }

    // Directory → collection tag, the Jekyll convention: a document under
    // `_<collection>/` belongs to that collection, the brand's own included.
    const collection = allCollections.find((entry) => inputPath.includes(`/${entry.dir}/`));
    if (collection) data.tags = [collection.name];

    // A BRAND collection's documents: the built-ins ship their own blueprint layouts and
    // meta, a declared collection's documents get theirs here. Without per-document meta
    // every one falls back to the site's title and description, an indexable
    // duplication.
    if (collection && dynamicCollections.includes(collection)) {
      applyDocumentData(collection, data, config.brand && config.brand.name);
    }

    // The OTHER half of the namespace rule: what is NOT in the config file may not go
    // under `config:`. Such a key (a typo like `them:`, or page data) merges into
    // `resolved.config` and is read by nothing, silently. It fails here for every
    // template with frontmatter, a collection document included.
    const ownFrontmatter = readOwnFrontmatter(inputPath) || {};
    if ('config' in ownFrontmatter) {
      const ownConfig = ownFrontmatter.config;

      // Before the membership check: a `config:` that is not a MAP of sections at all.
      // `resolved` deep-merges the page block OVER the seeded config, so a null (the
      // empty key), an array or a scalar REPLACES it and every config read on the page
      // renders empty, silently.
      if (!ownConfig || typeof ownConfig !== 'object' || Array.isArray(ownConfig)) {
        const shape = ownConfig === null || ownConfig === undefined
          ? 'an EMPTY key (null)'
          : (Array.isArray(ownConfig) ? 'an array' : `a ${typeof ownConfig}`);
        throw new Error(
          `[@omega.js/web:engine] ${inputPath}: \`config:\` is ${shape} — it must be a MAP of omega.json5 `
          + 'sections (config:\n  theme:\n    …). Any other shape REPLACES the whole merged config for this page, '
          + 'so every `resolved.config.*` read on it renders empty. Delete the key, or put the sections under it '
          + '(docs/web/frontmatter.md).',
        );
      }

      const strays = Object.keys(ownConfig).filter((key) => !isConfigSection(key));
      if (strays.length) {
        throw new Error(
          `[@omega.js/web:engine] ${inputPath}: \`config:\` carries `
          + `${strays.length > 1 ? 'keys' : 'a key'} ${strays.map((key) => `\`${key}\``).join(', ')} that omega.json5 has no `
          + `${strays.length > 1 ? 'sections' : 'section'} for, so nothing reads `
          + `${strays.length > 1 ? 'them' : 'it'}. \`config:\` holds omega.json5 sections ONLY `
          + `(${[...CONFIG_SECTIONS].join(', ')}); page machinery (meta, schema, redirect, catalog, translation.include) stays bare, and page `
          + 'CONTENT lives in {% section %} calls in the page body (docs/web/frontmatter.md).',
        );
      }
    }

    // The meta-only guard, for real files under pages/ (readOwnFrontmatter filters the
    // plumbing keys and answers null for virtual templates). A content key is deleted from
    // the cascade WHOLE, so a directory-data value merged under the same key drops too;
    // deleting the frontmatter key, what the warning says, restores it.
    if (/\/pages\//.test(inputPath)) {
      const own = readOwnFrontmatter(inputPath);
      const ownKeys = own ? Object.keys(own).filter((key) => !PAGE_FRONTMATTER_ALLOW.has(key)) : [];

      // A config section restated BARE is a build ERROR, not smuggled content: the two
      // namespaces are separate, so a bare `theme:` would look like it overrode
      // omega.json5 and reach nothing. `omega migrate` rewrites the page.
      const bareConfig = ownKeys.filter((key) => isConfigSection(key));
      if (bareConfig.length) {
        throw new Error(
          `[@omega.js/web:engine] ${inputPath}: frontmatter restates the config `
          + `${bareConfig.length > 1 ? 'sections' : 'section'} ${bareConfig.map((key) => `\`${key}\``).join(', ')} bare. `
          + 'A page overrides omega.json5 under a `config:` parent '
          + `(config:\n  ${bareConfig[0]}:\n    …); no config section keeps a bare spelling. `
          + 'Run `npx omega migrate --target=<name> --execute` at the brand root to move it (docs/web/frontmatter.md).',
        );
      }

      // `translation` is a config SECTION name opened to bare page frontmatter for
      // exactly ONE key, the page's own `include` switch. Anything else under it is
      // the bare restate the check above refuses for every other section.
      const pageTranslation = own && own.translation;
      const isTranslationBlock = pageTranslation && typeof pageTranslation === 'object' && !Array.isArray(pageTranslation);

      // A SCALAR `translation:` (`translation: false`) is the same mistake one
      // shape up: it looks like the page's own answer and reaches nothing, so
      // it is refused by name rather than stamping silently.
      if (pageTranslation !== undefined && !isTranslationBlock) {
        throw new Error(
          `[@omega.js/web:engine] ${inputPath}: bare \`translation:\` in page frontmatter is `
          + `${JSON.stringify(pageTranslation)}, and the page-level shape is \`translation: { include: true|false }\` `
          + "(this page's own answer to the site's `translation.include` list); the rest of the section is "
          + 'omega.json5 config, overridden under a `config:` parent (docs/web/frontmatter.md).',
        );
      }

      const strayTranslation = isTranslationBlock
        ? Object.keys(pageTranslation).filter((key) => !PAGE_TRANSLATION_KEYS.has(key))
        : [];
      if (strayTranslation.length) {
        throw new Error(
          `[@omega.js/web:engine] ${inputPath}: bare \`translation:\` in page frontmatter carries `
          + `${strayTranslation.map((key) => `\`${key}\``).join(', ')}. The only page-level translation key is `
          + '`include` (true/false, this page\'s own answer to the site\'s `translation.include` list); the rest of '
          + 'the section is omega.json5 config, overridden under a `config:` parent (docs/web/frontmatter.md).',
        );
      }

      const contentKeys = ownKeys.filter((key) => !isConfigSection(key));
      if (contentKeys.length) {
        for (const key of contentKeys) delete data[key];
        logger.warn(
          `${inputPath}: ignoring frontmatter content keys (${contentKeys.join(', ')}) — `
          + `consumer page frontmatter is meta-only (layout, permalink, meta, schema, config, catalog, translation); `
          + `content lives in {% section %} calls in the page body (docs/web/sections.md).`,
        );
      }
    }

    // The cascade IS the frontmatter render scope: a value reaching for one of the
    // consumer's own `_data` globals (`{{ brands.size }}` beside a `_data/brands.json`)
    // reads what a template render reads. The page's own pagination alias defers with
    // the per-page refs.
    frontmatter.resolveData(data, {
      globals: data,
      defer: aliasRoots(data),
      file: inputPath,
    });
  });

  // The meta-file lane's reader: sitemap.xml/pages.json/llms.txt read OTHER pages' data,
  // which may hold RAW Liquid from a layout, so this renders it against THAT item's scope.
  // Never read `item.data.resolved` instead: it seeds the site sections, so an entry with
  // no title of its own would inherit the SITE's.
  const dataAt = (data, dottedPath) => String(dottedPath).split('.')
    .reduce((node, key) => (node == null ? node : node[key]), data);
  eleventyConfig.addFilter('omega_rendered', (item, dottedPath) => {
    const value = dataAt(item && item.data, dottedPath);
    if (typeof value !== 'string' || !(value.includes('{{') || value.includes('{%'))) return value;
    const resolved = item.data.resolved;
    if (!resolved) return value; // no computed data (never in a real build) — raw beats crashing
    // THAT item's scope, whole: its pagination alias binding and the `_data`
    // globals its own cascade carries, since a generated page's per-document
    // title has to read the same here as in its own head.
    return frontmatter.render(value, {
      resolved,
      page: { ...resolved, resolved, url: item.url, slug: item.data.page.fileSlug, fileSlug: item.data.page.fileSlug },
      ...aliasScope(item.data),
    }, { globals: item.data, file: item.data.page.inputPath });
  });

  // A body that composes sections is Liquid-HTML, not prose: through the markdown
  // transform, blank lines inside the section markup become empty <p> elements that land
  // as REAL grid children. `omega customize` writes .html copies for the same reason;
  // hand-authored .md compositions get the rule here.
  eleventyConfig.addPreprocessor('omega-composition-liquid', 'md', (data, content) => {
    if (data.templateEngineOverride === undefined && /^\s*{%-?\s*(section|composition)\b/m.test(content)) {
      data.templateEngineOverride = 'liquid';
    }
  });

  // ---- Jekyll conventions + page.resolved equivalent. Every template's permalink resolves
  // through THIS, the global computed below and every gated virtual template (renderGate),
  // so the production /test omission covers a consumer's own /test page too.
  const resolvePermalink = (data) => {
    const permalink = jekyllPermalink(data, allCollections);
    if (environment === 'production' && typeof permalink === 'string' && DEV_ONLY_URL_RE.test(permalink)) {
      return false;
    }
    return permalink;
  };
  eleventyConfig.addGlobalData('eleventyComputed', {
    permalink: resolvePermalink,
    // Jekyll paginator compat: layouts iterate `paginator.posts` with Jekyll
    // post shapes (post.url, post.post.title), so items are flattened
    // ({ url, date, ...data }) — references, not copies.
    paginator: (data) => {
      const p = data.pagination;
      if (!p || !p.items) return undefined;
      const totalPages = (p.pages || []).length;
      return {
        posts: p.items.map(jekyllDoc),
        page: p.pageNumber + 1,
        per_page: p.items.length,
        total_pages: totalPages,
        previous_page: p.pageNumber > 0 ? p.pageNumber : null,
        previous_page_path: (p.href && p.href.previous) || null,
        next_page: p.pageNumber + 2 <= totalPages ? p.pageNumber + 2 : null,
        next_page_path: (p.href && p.href.next) || null,
      };
    },
    // What this page loads, off the content-hash manifest (src/page-assets.js):
    // its own assets keyed by URL, its layout chain's, and the modulepreload
    // links beside each module entry.
    pageAssets: (data) => pageAssets(data.assetManifest, data.page.url),
    layoutAssets: (data) => layoutAssets(data.assetManifest, layoutChain(data.layout)),
    modulePreloads: (data) => modulePreloads(data.assetManifest, data.page.url, layoutChain(data.layout)),
    resolved: (data) => {
      // resolved = build facts ← layout chain ← page data, PLUS the config namespace: the
      // WHOLE brand config is seeded (never a filtered subset: a brand section with no
      // schema rule is config too), so a layout's or page's `config:` wins key by key.
      // `resolved.meta` gets ONE seed, the index floor below: meta is page machinery.
      const out = {};
      for (const key of Object.keys(site)) {
        if (!resolvedSiteExclude.has(key)) out[key] = site[key];
      }
      out.config = config;

      // The site-wide index default, `targets.web.meta.index`: a SEED under the page's own
      // `meta:`, so a page's `meta.index: true` exempts itself, and every signal (robots,
      // sitemap.xml, llms.txt, pages.json) reads the one resolved answer. Only the
      // LITERAL false takes a whole site off search.
      if (config.meta && config.meta.index === false) out.meta = { index: false };

      for (const key of Object.keys(data)) {
        if (!RESOLVED_OMIT.has(key)) out[key] = deepMerge(out[key], data[key]);
      }

      // Parity repair, sidecar lane: the page's own data file is the sanctioned page-level
      // lane for shell-layout band data, so its keys are re-applied here with the
      // arrays-replace rule. It sits BELOW the template's own frontmatter, exactly where
      // the cascade puts it.
      const sidecar = readSidecarData(data.page.inputPath);
      if (sidecar) {
        for (const key of Object.keys(sidecar)) {
          out[key] = deepMerge(out[key], sidecar[key]);
        }
      }

      // Parity repair, collections lane: Eleventy's cascade merge concats arrays and lets a
      // layout-default object beat a doc scalar, so the template's OWN frontmatter is
      // re-applied with OUR semantics (arrays REPLACE). A page filters to the allow set,
      // or the content keys the guard stripped would re-enter here.
      const own = readOwnFrontmatter(data.page.inputPath);
      if (own) {
        const isPage = /\/pages\//.test(data.page.inputPath);
        for (const key of Object.keys(own)) {
          if (isPage && !PAGE_FRONTMATTER_ALLOW.has(key)) continue;
          out[key] = deepMerge(out[key], own[key]);
        }
      }

      // The index posture's AUTOMATIC exclusions, applied last because they are not
      // overridable; pages 2..N of a LISTING duplicate page 1. Alias pagination is exempt:
      // its page number is an index into taxonomy terms. Eleventy's dependency pass probes
      // with proxies, so the number is only a number on a real render.
      const pageNumber = data.pagination && !data.pagination.alias && data.pagination.pageNumber;
      const url = typeof data.page.url === 'string' ? data.page.url : '';
      const layoutName = typeof out.layout === 'string' ? out.layout : '';

      if (out.draft
        || DEV_ONLY_URL_RE.test(url)
        || url.startsWith('/admin/')
        || layoutName.includes('redirect')
        || (typeof pageNumber === 'number' && pageNumber > 0)) {
        out.meta = { ...out.meta, index: false };
      }

      // The render-time pass every deferred ref waits for: Liquid a LAYOUT contributed, the
      // pagination alias, and the RAW values the sidecar re-apply put back. `resolved` is
      // in scope because layout defaults template on the merged data; `page.resolved` is
      // the legacy spelling. Copy-on-write: shared cascade sub-objects are never mutated.
      return frontmatter.renderData(out, {
        resolved: out,
        page: { ...out, resolved: out, url: data.page.url, slug: data.page.fileSlug, fileSlug: data.page.fileSlug },
        ...aliasScope(data),
      }, { globals: data, file: data.page.inputPath });
    },
  });

  // page.url parity with Jekyll: the flat `about.html` output
  // still reads as '/about' everywhere templates look (canonical, hreflang,
  // data-page-path, nav active-detection, collection doc.url). index.html
  // outputs are collapsed to directory URLs by Eleventy before transforms run.
  eleventyConfig.addUrlTransform(({ url }) => {
    if (typeof url === 'string' && url.endsWith('.html')) {
      return url.slice(0, -'.html'.length);
    }
    return undefined;
  });

  // ---- Collections: posts, alternatives, team, blog taxonomy, and the
  // brand's own collections plus their taxonomies
  registerCollections(eleventyConfig, collectionsHolder, dynamicCollections);

  // ---- Dev-mode collection limiting: the sampled-out documents never enter the build at
  // all. The config is validated in EVERY environment (a typo must fail `omega build`
  // too), but only a development build samples.
  applyCollectionLimits(eleventyConfig, {
    consumerDir: options.consumerDir,
    limits: config.dev && config.dev.limitCollections,
    collections: dynamicCollections,
    env: options.env,
  });

  // ---- The live decisions: which URLs the consumer's own pages claim, and which
  // collections the brand has real content in. Both are CONTENT facts, asked at render
  // time: a config-time value would refresh only through a config reset, which the
  // incremental contract forbids on a page edit.
  const decisions = createDecisions({
    consumerDir: options.consumerDir,
    collectionDirs: SAMPLE_SETS.map((set) => set.collectionDir),
    env: options.env,
  });
  // Re-scan before every REBUILD, so a render can never read a decision older than its own
  // build, whichever watcher saw the file event first. The dev loop's rescan watcher is
  // the prompt lane; this is the ordering guarantee.
  if (environment !== 'production') {
    eleventyConfig.on('eleventy.before', () => decisions.refresh());
  }

  // ---- Default pages: virtual templates the consumer takes over by claiming the same
  // permalink. Production never registers the showcase or the framework's /test pages: a
  // page rendering EVERY section keeps every section's CSS alive through the PurgeCSS
  // scan. A consumer's own /test page is shut by resolvePermalink above.
  const frameworkPages = [
    ...[...collectLayered([path.join(defaultsDir, 'pages')])]
      .map(([rel, abs]) => ({ virtual: `omega-defaults/${rel}`, label: `defaults/pages/${rel}`, abs })),
    ...(environment === 'production' ? [] : [...collectLayered([path.join(defaultsDir, 'showcase')])]
      .map(([rel, abs]) => ({ virtual: `omega-defaults/showcase/${rel}`, label: `defaults/showcase/${rel}`, abs }))),
  ].map((page) => {
    const raw = reads.read(page.abs);
    return { ...page, raw, url: permalinkOf(raw) };
  }).filter((page) => !(environment === 'production' && DEV_ONLY_URL_RE.test(page.url || '')));

  for (const page of frameworkPages) {
    // Registered UNCONDITIONALLY, gated at render time: suppression is a live
    // answer now, and a template skipped at config time could only come back
    // through a config reset.
    eleventyConfig.addTemplate(page.virtual, page.raw, renderGate(() => !decisions.suppresses(page.url), resolvePermalink));
  }

  // ---- Shortlinks: a redirect page per socials entry (`/<platform>`) and per target
  // artifact (/download/mac, /extension/chrome), on the same lane and gate as the default
  // pages above, so a consumer page at one of them takes just that URL over. The target
  // map is the one /download and /extension render from.
  const shortlinkPages = [
    ...socialPages(readSocials(config.socials)),
    ...targetShortlinkPages(readTargetShortlinks(site)),
  ];
  for (const page of shortlinkPages) {
    eleventyConfig.addTemplate(page.virtual, page.raw, renderGate(() => !decisions.suppresses(page.url), resolvePermalink));
  }

  // ---- Dynamic pages: the listing and category pages of every collection the brand
  // declared, on the SAME lane as the default pages above. Their permalink is only known
  // per RENDER (the listing's page number, the category's slug), so the gate asks the
  // live decisions about that page's own URL.
  const dynamicPages = dynamicCollections.flatMap(collectionPages);
  for (const page of dynamicPages) {
    eleventyConfig.addTemplate(page.virtual, page.raw, {
      eleventyComputed: {
        permalink: (data) => {
          const url = page.urlOf(data);
          return url && !decisions.suppresses(url) ? `${url}.html` : false;
        },
      },
    });
  }

  // The collision picture: the default pages plus every generated page whose
  // URL is a config-time fact (a listing's own page 1). A category page's URL
  // is a CONTENT fact — it exists because a document names that term — so it
  // can only be answered by the render-time gate above.
  decisions.framework([...frameworkPages, ...shortlinkPages, ...dynamicPages].filter((page) => page.url));

  // ---- Sample content (development only), as virtual templates under the matching
  // collection segment, so they ride the exact same lane as real content. Dates ROLL with
  // the build day (docs/web/omega-sections-spec.md §8). The FIRST consumer file in a
  // collection removes its samples on the very next render.
  if (environment !== 'production') {
    const sampleAnchorMs = resolveAnchor(options.sampleAnchor, { env: options.env });
    for (const set of SAMPLE_SETS) {
      for (const { name, content } of generateSampleSet(defaultsDir, set, sampleAnchorMs)) {
        eleventyConfig.addTemplate(
          `omega-defaults/${set.collectionDir}/${name}`,
          content,
          renderGate(() => !decisions.hasOwn(set.collectionDir), resolvePermalink),
        );
      }
    }
  }

  // ---- Globals. ONE instant per build, so every stamp below names the same
  // moment instead of drifting a millisecond apart.
  const buildTime = new Date();
  // site.time: Jekyll's build timestamp, kept as a real build fact: the head's
  // `article:modified_time` and the foot's BlogPosting `dateModified` both read it, and
  // unset they ship EMPTY on every post.
  site.time = buildTime.toISOString();
  // site.omega carries the runtime site values the core includes read
  // (cache_breaker in the @omega.js/client bake, date.year in the
  // copyright meta, date.iso as the sitemap/feed build stamp,
  // placeholder.src in lazy-loaded imgs).
  site.omega = {
    // The build stamp the runtime lazy-loader appends (cb=): same value as
    // omega_cachebreak and the omega-cachebreak-img transform.
    cache_breaker: CACHE_TIMESTAMP,
    // The WEBSITE TARGET's own package version, handed in by the caller because the engine
    // only ever sees the src dir. null leaves @omega.js/client on its build-stamp fallback
    // for the release tag.
    version: options.version || null,
    date: { year: buildTime.getFullYear(), iso: site.time },
    placeholder: { src: 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==' },
    ...(config.omega || {}),
  };
  // site.characters: the literal-character set templates interpolate rather than type
  // (head.html's copyright meta reads characters.copyright). A brand key wins, like
  // site.omega's.
  site.characters = {
    asterisk: '*',
    'brace-left': '{',
    'brace-right': '}',
    'brace-both': '{}',
    'bracket-left': '[',
    'bracket-right': ']',
    'bracket-both': '[]',
    copyright: '©',
    underscore: '_',
    ...(config.characters || {}),
  };
  eleventyConfig.addGlobalData('site', site);
  // What the head include cannot derive in Liquid (og:locale, the first-paint
  // starter's reveal stagger) arrives as computed globals from its JS home.
  registerHeadGlobals(eleventyConfig, { language: config.translation?.default || 'en' });
  // `jekyll.environment` is the build's verdict for templates (the root layout's
  // `data-environment`, the draft filters). The local stack's `dev` map rides the one
  // build snapshot below instead, the only thing a browser reads it from.
  eleventyConfig.addGlobalData('jekyll', { environment });
  // OMEGA_BUILD_JSON: the ONE build snapshot every browser surface reads, a `build.js` at
  // the site root (docs/web/index.md). What goes INSIDE `config` is @omega.js/config's
  // call (clientConfig), never a subset wired here. Composed ONCE per build; `omega dev`
  // rewrites the dev map per response, so an earlier build still serves the live stack.
  const composeSiteBuildJson = () => buildJsonKit.composeBuildJson({
    config,
    pkg: { name: options.packageName || null, version: options.version || null },
    // The same three keys every surface records: a dev/watch run is not a build,
    // and web publishes through the deploy lane rather than the build.
    mode: { environment, build: !options.dev, publish: false },
    license: site.license,
    facts: {
      runtime: 'web',
      environment,
      // The website target's own package version: the release tag every error
      // report carries as `<brand.id>@<version>`
      version: options.version || null,
      // A NUMBER, like every other surface bakes it: @omega.js/client derives
      // buildTimeISO from it, and a string date is an Invalid Date.
      buildTime: Number(CACHE_TIMESTAMP) || 0,
      // WHICH target this site IS: the CMS routes the admin pages call
      // take it, because one backend serves every website the brand runs
      target: site.target.name,
      dev: (typeof options.dev === 'function' ? options.dev() : options.dev) || null,
    },
  });
  // Written on the way IN, to the run's REAL output dir: `directories.output`
  // is what the Eleventy instance was constructed with (the `dir` the event
  // carries is the config's own default, `_site`, which no OMEGA lane uses).
  eleventyConfig.on('eleventy.before', () => {
    buildJsonKit.writeBuildJs(path.resolve(eleventyConfig.directories.output), composeSiteBuildJson());
  });

  // A page's own `config:` block has to reach the browser's RUNTIME read too (a page that
  // switches the chat widget off), and build.js is the whole site's. So a page whose
  // merged view DIFFERS emits one line after the loader tag with exactly the sections
  // that differ, through the same subset gate.
  let siteClient = null;
  eleventyConfig.addFilter('omega_page_config', (pageConfig, pageBlock) => {
    const sections = Object.keys(pageBlock || {});
    if (!sections.length) return null;

    siteClient = siteClient || clientConfig(config);
    const merged = clientConfig(pageConfig || config);
    const delta = {};
    for (const section of sections) {
      if (!(section in merged)) continue;
      if (JSON.stringify(merged[section]) === JSON.stringify(siteClient[section])) continue;
      delta[section] = merged[section];
    }

    return Object.keys(delta).length ? delta : null;
  });

  // The manifest is a FUNCTION: an object handed to addGlobalData is snapshotted into the
  // data cascade at registration, so what a dev rebuild folds into the live manifest (it
  // mutates that object in place) would be invisible to every later render.
  const emptyManifest = { js: { pages: {}, layouts: {} }, css: { pages: {}, layouts: {} } };
  eleventyConfig.addGlobalData('assetManifest', () => options.assetManifest || emptyManifest);

  // ---- Icon inlining (dev AND prod): every empty `<i>` whose classes name an icon gets
  // that icon's SVG inlined, so static chrome never flashes. It emits exactly what the
  // runtime watcher would have produced (runtime/icons.js), and its stamp tells the
  // watcher to leave the element alone.
  const loadIcon = createIconLoader({
    svgsDirs: [path.join(coreDir, 'icons'), ...fa.svgsDirs],
    aliasFile: fa.aliasFile,
  });
  // Warn ONCE per name per build: a missing icon in packaged chrome is a
  // framework bug a consumer cannot fix, and the marker the pass leaves on the
  // element is what the dev audit reports in the browser.
  const warnedIcons = new Set();
  eleventyConfig.addTransform('omega-inline-icons', function (content) {
    if (this.page.outputPath && this.page.outputPath.endsWith('.html')) {
      return inlineIcons(content, loadIcon, (key) => {
        if (warnedIcons.has(key)) return;
        warnedIcons.add(key);
        logger.warn(`no SVG in the icon set for "${key}" — rendering an empty icon`);
      });
    }
    return content;
  });

  // ---- Image cache-breaker (dev AND prod): every local <img>/<source> URL
  // in a .html output carries ?cb=<build stamp> so image edits show up on
  // rebuilds. Registered before the minifier (transforms run in order) and
  // shares the omega_cachebreak filter's stamp — one value per build process.
  const { cachebreakHtml } = require('./cachebreak-html.js');
  eleventyConfig.addTransform('omega-cachebreak-img', function (content) {
    if (this.page.outputPath && this.page.outputPath.endsWith('.html')) {
      return cachebreakHtml(content, CACHE_TIMESTAMP);
    }
    return content;
  });

  // ---- Base path: a site mounted under a URL path (a GitHub Pages project site) gets
  // every root-relative URL it emits placed under that path, plus the stamp the browser
  // half reads (src/path-prefix.js). Registered ONLY when a prefix is set, so a build at
  // the domain root runs no pass. The dev server serves at the root.
  const pathPrefix = resolvePathPrefix(options.pathPrefix);
  if (pathPrefix) {
    eleventyConfig.addTransform('omega-path-prefix', function (content) {
      if (this.page.outputPath && this.page.outputPath.endsWith('.html')) {
        return prefixHtml(content, pathPrefix);
      }
      return content;
    });
  }

  // ---- Production HTML minification. Only
  // .html outputs — the meta-files (sitemap.xml, feeds, robots.txt, …) ship
  // exactly as their templates render them.
  if (environment === 'production') {
    const { minifyHtml } = require('./minify-html.js');
    eleventyConfig.addTransform('omega-minify-html', function (content) {
      if (this.page.outputPath && this.page.outputPath.endsWith('.html')) {
        return minifyHtml(content);
      }
      return content;
    });
  }

  return { site, config, layers, layoutMap, frontmatter, suppressed: decisions.suppressedUrls(), decisions, collectionsHolder };
}

/**
 * One Eleventy collection item as a JEKYLL document: the flat shape layouts
 * iterate (`post.url`, `post.date`, `post.post.title`) plus `post.content`.
 *
 * `content` is LAZY and non-enumerable: Eleventy renders collection content AFTER
 * computed data resolves, so an eager or enumerable read throws its premature-use
 * error in every data walk that copies the doc. `id` is the holder doc's and sits
 * before the data spread, so a document's explicit frontmatter id wins.
 * @param {object} item - an Eleventy collection item, or a holder doc
 * @returns {object} the Jekyll doc shape
 */
function jekyllDoc(item) {
  const identity = item.id === undefined ? {} : { id: item.id };
  const doc = { ...identity, url: item.url, date: item.date, ...item.data };
  Object.defineProperty(doc, 'content', {
    get: () => item.templateContent,
    enumerable: false,
    configurable: true,
  });
  return doc;
}

/**
 * The permalink every template computes — the ONE Jekyll-convention rule, so a
 * gated virtual template (renderGate below) resolves its URL exactly like an
 * ungated one.
 * @param {object} data - the template's data cascade
 * @param {object[]} collections - the declared collections: `{ dir: '_<name>', base }`, where a document under `dir` publishes at `<base>/<slug>`
 * @returns {string|object|undefined} the permalink Eleventy writes to
 */
function jekyllPermalink(data, collections) {
  const inputPath = data.page.inputPath;
  let permalink = data.permalink;
  // Collection URLs mirror Jekyll's defaults (fileSlug strips the dated-filename part),
  // but an EXPLICIT permalink in the doc's frontmatter wins. '' counts as absent:
  // Eleventy's computed dependency pass probes with an empty-string proxy, and that
  // probe value persists into the data.
  if (permalink === undefined || permalink === '') {
    const collection = collections.find((entry) => inputPath.includes(`/${entry.dir}/`));
    // Any other page under pages/ serves at its file path; a paginated one's
    // later pages follow it as `<path>/<number>` (page 2 onward).
    const pageUrl = pageUrlFromPath(inputPath);
    const pageNumber = data.pagination ? data.pagination.pageNumber : 0;
    if (collection) permalink = `${collection.base}/${data.page.fileSlug}`;
    else if (pageUrl) permalink = pageNumber > 0 ? `${pageUrl.replace(/\/$/, '')}/${pageNumber + 1}` : pageUrl;
  }
  // Jekyll flat URLs: `/about` writes `about.html`, NOT `about/index.html`. A whitelist of
  // real output extensions, NOT path.extname: dotted slugs (`/updates/v1.0.0`) must still
  // get their .html. Liquid-carrying permalinks (pagination/taxonomy) can't be shape-tested
  // as raw strings, so they spell their full shape and pass through untouched.
  const KNOWN_EXT = /\.(html|xml|txt|json|js|css|webmanifest|svg|ics|pdf)$/i;
  if (typeof permalink === 'string' && !/[{}]/.test(permalink)
      && !KNOWN_EXT.test(permalink) && !permalink.endsWith('/')) {
    return `${permalink}.html`;
  }
  return permalink;
}

/**
 * The render-time gate of a virtual template, which decides per BUILD whether it SHIPS.
 *
 * A shut gate does NOT skip the render: a template error inside a suppressed default
 * page is still a fatal build error. And a PAGINATED template never sees the gate's
 * `eleventyExcludeFromCollections` (Eleventy reads it off the raw frontmatter), so
 * every paginated default spells the key itself (test/content/collections-gate.test.js).
 * @param {function} isActive - () => boolean, asked at data time
 * @param {function} resolvePermalink - the build's shared permalink resolver (jekyllPermalink plus the production /test omission)
 * @returns {object} addTemplate data
 */
function renderGate(isActive, resolvePermalink) {
  return {
    eleventyComputed: {
      // Open gate: the same permalink the global computed would have produced
      // (a per-template `eleventyComputed.permalink` replaces that key).
      permalink: (data) => (isActive() ? resolvePermalink(data) : false),
      // Open gate: the page's OWN frontmatter answer stands VERBATIM — `true`,
      // the list-of-collections form, or undefined for the pages that never
      // set it. Narrowing it to a boolean here would quietly rewrite a
      // template's own answer into one this gate never asked about.
      eleventyExcludeFromCollections: (data) => (isActive() ? data.eleventyExcludeFromCollections : true),
    },
  };
}

module.exports = { configureOmega };
