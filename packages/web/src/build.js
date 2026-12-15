/**
 * Full production build orchestration — the seed of `omega build` (B3):
 * assets (esbuild page modules + layered sass) → Eleventy → PurgeCSS, with
 * per-phase timings returned for benches and CLIs. Consumer-agnostic: the
 * caller supplies the consumer dir + site data; framework content (themes,
 * core, default pages) defaults to what ships with the package.
 */
const fs = require('node:fs');
const path = require('node:path');
const { buildAssets, purgeCss } = require('./assets.js');
const { resolvePathPrefix } = require('./path-prefix.js');
const { buildServiceWorker, writeBuildMeta } = require('./service-worker.js');
const { copyStaticAssets, hasFaviconSet, brandmarkSvgUrl } = require('./static-assets.js');
const { processImages } = require('./imagemin.js');
const { configureOmega } = require('./engine.js');
const { emitIcons } = require('@omega.js/devkit/icons');
const { emitLanguageFlags } = require('./language-flags.js');
const { resolveThemeLayers } = require('./layers.js');
const { getEnvironment, setEnvironment } = require('@omega.js/config/environment');
const { PATHS } = require('./paths.js');
const { writeJson } = require('@omega.js/devkit/write-json');

/**
 * Build a consumer site end to end. `outDir` is cleared first.
 * @param {object} options - consumerDir (Eleventy input), siteData (resolved config), outDir, clientEntry (the client alias)
 * @param {string} [options.version] - the consumer package version; `packageName` is its name (both go in the page bake)
 * @param {string} [options.themesDir] - packaged by default, as `coreDir` and `defaultsDir` are; `activeTheme` defaults to siteData.theme.id; `layoutMode` is 'virtual' (default) or 'farm', which links into `farmDir`
 * @param {Array<{src: string, dest: string}>} [options.staticDirs] - verbatim copies, later entries win; `siteAssetsDir` is the consumer's asset layer
 * @param {{ cacheDir: string, log?: function }} [options.imagemin] - the responsive image matrix (omit to skip); `skipPurge` skips PurgeCSS
 * @param {string} [options.pathPrefix] - base path (default OMEGA_PATH_PREFIX, then the root); `license` is the stamp for site.license
 * @param {function} [options.onPhase] - (name, seconds) after each phase; `manifestPath` also writes the asset manifest there
 * @param {object} [options.env] - the environment object the whole build reads (default process.env); `environment` is written to it first
 * @returns {Promise<{ timings: object, htmlCount: number, manifest: object, pathPrefix: string }>}
 */
async function buildSite(options) {
  const { env = process.env } = options;
  // A lane that named an environment makes it THE input of this `env`, and
  // everything downstream reads that one answer, never `options.environment`.
  const environment = options.environment ? setEnvironment(options.environment, { env }) : getEnvironment({ env });
  const themesDir = options.themesDir || PATHS.themes;
  const coreDir = options.coreDir || PATHS.core;
  const defaultsDir = options.defaultsDir || PATHS.defaults;
  const activeTheme = options.activeTheme || (options.siteData.theme && options.siteData.theme.id) || 'classy';
  const themeLayerDirs = resolveThemeLayers({ activeTheme, consumerDir: options.consumerDir, themesDir });
  // Base path, read ONCE here and handed to both emit lanes. The env var
  // is the publisher's channel (workkit's publish derives it from the Pages
  // API); `omega dev` never comes through here, so the dev server keeps serving
  // at the root no matter what the environment says.
  const pathPrefix = resolvePathPrefix(
    options.pathPrefix === undefined ? env.OMEGA_PATH_PREFIX : options.pathPrefix,
  );

  const timings = {};
  const started = process.hrtime.bigint();
  const phase = async (name, fn) => {
    const t0 = process.hrtime.bigint();
    const result = await fn();
    timings[name] = Number(process.hrtime.bigint() - t0) / 1e9;
    if (options.onPhase) options.onPhase(name, timings[name]);
    return result;
  };

  fs.rmSync(options.outDir, { recursive: true, force: true });

  // ---- assets first: the manifest feeds the head/foot includes
  const manifest = await phase('assets', () =>
    buildAssets({
      layers: [
        ...(options.siteAssetsDir ? [options.siteAssetsDir] : []),
        ...themeLayerDirs,
        coreDir,
      ],
      themeRoots: themeLayerDirs,
      sectionRoots: [options.consumerDir, ...themeLayerDirs],
      themesDir,
      coreDir,
      outDir: options.outDir,
      clientEntry: options.clientEntry,
      pathPrefix,
      env,
    })
  );
  manifest.favicons = hasFaviconSet(options.staticDirs);
  manifest.brandmarkSvg = brandmarkSvgUrl(options.staticDirs);
  if (options.manifestPath) {
    writeJson(options.manifestPath, manifest);
  }

  // ---- service worker + build meta: /service-worker.js, /build.json
  //      (/build.js is the engine's, written on the way into the Eleventy run)
  await phase('service-worker', async () => {
    writeBuildMeta({
      siteData: options.siteData,
      outDir: options.outDir,
      env,
      version: options.version,
      consumerDir: options.consumerDir,
      clientEntry: options.clientEntry,
      manifest,
    });
    return buildServiceWorker({
      consumerDir: options.consumerDir,
      outDir: options.outDir,
      clientEntry: options.clientEntry,
      env,
    });
  });

  // ---- runtime icon set (assets/icons/) — feeds the browser-side auto-render,
  //      plus the language-named flag aliases the client switcher fetches
  await phase('icons', () => {
    const icons = emitIcons({
      outDir: options.outDir,
      coreIconsDir: path.join(coreDir, 'icons'),
      env,
    });
    emitLanguageFlags({ outDir: options.outDir });
    return icons;
  });

  // ---- static assets: core images, derived brand images, consumer src/assets
  if (options.staticDirs && options.staticDirs.length) {
    await phase('static', () => copyStaticAssets({ staticDirs: options.staticDirs, outDir: options.outDir }));
  }

  // ---- responsive image matrix over the shipped images (build-time only)
  let imagemin = null;
  if (options.imagemin) {
    imagemin = await phase('imagemin', () => processImages({
      imagesDir: path.join(options.outDir, 'assets', 'images'),
      cacheDir: options.imagemin.cacheDir,
      log: options.imagemin.log,
    }));
  }

  // ---- Eleventy
  await phase('eleventy', async () => {
    const Eleventy = require('@11ty/eleventy').default;
    const elev = new Eleventy(options.consumerDir, options.outDir, {
      quietMode: true,
      configPath: false,
      config: (eleventyConfig) =>
        configureOmega(eleventyConfig, {
          consumerDir: options.consumerDir,
          siteData: options.siteData,
          themesDir,
          coreDir,
          defaultsDir,
          activeTheme,
          layoutMode: options.layoutMode,
          farmDir: options.farmDir,
          assetManifest: manifest,
          env,
          environment,
          version: options.version,
          packageName: options.packageName,
          pathPrefix,
          license: options.license,
        }),
    });
    await elev.write();
  });

  // ---- PurgeCSS over the rendered HTML
  if (!options.skipPurge) {
    await phase('purge', () => purgeCss({ outDir: options.outDir, manifest, purgecss: options.siteData.purgecss }));
  }

  timings.total = Number(process.hrtime.bigint() - started) / 1e9;
  return { timings, htmlCount: countHtml(options.outDir), manifest, imagemin, pathPrefix };
}

/**
 * Count .html files under a directory.
 * @param {string} dir
 * @returns {number}
 */
function countHtml(dir) {
  let count = 0;
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.html')) count++;
  }
  return count;
}

module.exports = { buildSite };
