/**
 * Layered file resolution — SSG-agnostic core of the OMEGA theme system.
 *
 * A "layer chain" is an ordered list of directories (site → active theme →
 * base theme → core); for any relative path the FIRST layer that contains it
 * wins. Every chain comes from `layerRoots`, one row of the LANES table per
 * lane, and nothing else types a list of layer folders.
 *
 * Every read goes through the captured-read helper (@omega.js/devkit/reads): inside a
 * config build that is what registers each probed layer dir as a dev watch
 * target, including the ones that do not exist yet.
 */
const path = require('node:path');
const { levelDir, schemaDefaults } = require('@omega.js/config');
const reads = require('@omega.js/devkit/reads');
const { PATHS } = require('./paths.js');

// The skin a config naming no theme rides.
const DEFAULT_THEME = schemaDefaults('web').theme.id;

// One row per lane: the folder each level contributes, joined under that level's
// root, or null where the level has no part in the lane. The framework level is
// `[root, folder]`, its root one of frameworkDirs' answers: core for the template
// and asset lanes, the defaults tree for the page lanes.
const LANES = {
  layouts: { consumer: '_layouts', theme: '_layouts', framework: ['coreDir', '_layouts'] },
  includes: { consumer: '_includes', theme: '_includes', framework: ['coreDir', '_includes'] },
  sections: { consumer: '', theme: '', framework: null },
  assets: { consumer: 'assets', theme: '', framework: ['coreDir', ''] },
  pages: { consumer: null, theme: null, framework: ['defaultsDir', 'pages'] },
  showcase: { consumer: null, theme: null, framework: ['defaultsDir', 'showcase'] },
};

/**
 * Collect EVERY layer that provides each relative path, in layer order. The
 * first entry of each list is the winner; the rest are what it shadows —
 * which is what the override map (`omega customize --list`) reports.
 * @param {string[]} layerDirs - ordered layer dirs (first wins)
 * @param {RegExp} [filter] - only include matching relative paths
 * @returns {Map<string, Array<{ dir: string, file: string }>>} relative path → providers
 */
function collectProviders(layerDirs, filter) {
  const providers = new Map();

  for (const dir of layerDirs) {
    if (!reads.dirExists(dir)) continue;

    for (const entry of reads.readdir(dir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;

      const rel = path.relative(dir, path.join(entry.parentPath, entry.name));
      if (filter && !filter.test(rel)) continue;
      if (!providers.has(rel)) providers.set(rel, []);
      providers.get(rel).push({ dir, file: path.join(dir, rel) });
    }
  }

  return providers;
}

/**
 * Collect the layered union of files under a list of layer directories.
 * @param {string[]} layerDirs - ordered layer dirs (first wins)
 * @param {RegExp} [filter] - only include matching relative paths
 * @returns {Map<string, string>} relative path → winning absolute path
 */
function collectLayered(layerDirs, filter) {
  const winners = new Map();

  for (const [rel, providers] of collectProviders(layerDirs, filter)) {
    winners.set(rel, providers[0].file);
  }

  return winners;
}

/**
 * Resolve the ordered theme layer dirs for an active theme: each id's folder is won
 * whole at `themes/<id>` by the target, else the brand, else its company, else the
 * package. Every chain ends at `base`, the structural markup layer with the neutral
 * `omega-*` vocabulary; themes are skins over it.
 * @param {object} options
 * @param {string} options.activeTheme - theme id (activeThemeOf answers it)
 * @param {string} [options.consumerDir] - the target's src dir
 * @param {string|null} [options.brandRoot] - the brand root, and `companyRoot` its company tree (consumer.js's brandLevels)
 * @param {string} options.themesDir - packaged themes root
 * @returns {string[]} ordered theme layer dirs (active first, base last)
 */
function resolveThemeLayers({ activeTheme, consumerDir, brandRoot, companyRoot, themesDir }) {
  const resolveId = (id) => {
    const held = levelDir(path.join('themes', id), { targetRoot: consumerDir, brandRoot, companyRoot, isDir: reads.dirExists });
    // The package is the weakest level, so its folder answers for an id no level above holds
    return held ? held.path : path.join(themesDir, id);
  };
  return [...new Set([activeTheme, 'base'])].map(resolveId);
}

/**
 * The active theme id: the caller's `activeTheme`, else the config's
 * `theme.id`, else the default skin.
 * @param {object} options - { activeTheme, siteData }
 * @returns {string} theme id
 */
function activeThemeOf({ activeTheme, siteData }) {
  return activeTheme || siteData?.theme?.id || DEFAULT_THEME;
}

/**
 * The framework's own folders, each the packaged one unless the caller names another.
 * @param {object} options - { themesDir, coreDir, defaultsDir }
 * @returns {{ themesDir: string, coreDir: string, defaultsDir: string }}
 */
function frameworkDirs({ themesDir, coreDir, defaultsDir }) {
  return {
    themesDir: themesDir || PATHS.themes,
    coreDir: coreDir || PATHS.core,
    defaultsDir: defaultsDir || PATHS.defaults,
  };
}

/** The theme chain of a set of layer options (layerRoots' own). */
function themeLayersOf(options) {
  const { consumerDir, brandRoot, companyRoot } = options;
  return resolveThemeLayers({ activeTheme: activeThemeOf(options), consumerDir, brandRoot, companyRoot, themesDir: frameworkDirs(options).themesDir });
}

/**
 * The ordered roots of one lane, strongest first, each labelled by its level.
 * @param {string} lane - a LANES key
 * @param {object} options - { consumerDir, brandRoot, companyRoot, siteData, activeTheme, themesDir, coreDir, defaultsDir }
 * @returns {Array<{ dir: string, layer: string }>} `layer` is `consumer`, `theme:<id>` or `framework`
 */
function layerRoots(lane, options) {
  const row = LANES[lane];
  if (!row) {
    throw new Error(`[@omega.js/web:layers] unknown lane "${lane}": the lanes are ${Object.keys(LANES).join(', ')}`);
  }
  const dirs = frameworkDirs(options);
  const themes = row.theme === null ? [] : themeLayersOf(options);

  return [
    ...(row.consumer === null ? [] : [{ dir: path.join(options.consumerDir, row.consumer), layer: 'consumer' }]),
    ...themes.map((theme) => ({ dir: path.join(theme, row.theme), layer: `theme:${path.basename(theme)}` })),
    ...(row.framework === null ? [] : [{ dir: path.join(dirs[row.framework[0]], row.framework[1]), layer: 'framework' }]),
  ];
}

/**
 * One lane's ordered folders, without their labels.
 * @param {string} lane - a LANES key
 * @param {object} options - layerRoots' options
 * @returns {string[]} folders, strongest first
 */
function layerDirs(lane, options) {
  return layerRoots(lane, options).map((root) => root.dir);
}

/**
 * The layer lists the asset build takes: the `assets` and `sections` lanes, and
 * the theme roots among them (the build names its own suffix and twin by them).
 * @param {object} options - layerRoots' options
 * @returns {{ layers: string[], themeRoots: string[], sectionRoots: string[] }}
 */
function assetLayers(options) {
  return {
    layers: layerDirs('assets', options),
    themeRoots: themeLayersOf(options),
    sectionRoots: layerDirs('sections', options),
  };
}

module.exports = {
  collectLayered, collectProviders, resolveThemeLayers, activeThemeOf, frameworkDirs,
  layerRoots, layerDirs, assetLayers, LANES, DEFAULT_THEME,
};
