/**
 * Assets reconcile: DELETE the files under `.omega/assets/` that the brand's
 * sources do not derive, so dropping `assets/logo/wordmark.svg` takes its
 * variants with it.
 *
 * Deleting is safe HERE and only here: the dir is a machine-owned, gitignored
 * cache. The brand's committed `assets/` are SOURCES and never touched. The
 * derived set comes from the SAME names the writers use (lib/derived.js), and
 * the diff runs only inside the operations' own output dirs.
 */
const { join } = require('node:path');
const fs = require('node:fs');
const jetpack = require('fs-jetpack');
const { levelFile } = require('@omega.js/config');

const { PROCESSING_RULES, SOCIAL_ICON_CONFIG, TEMPLATE_CONFIG } = require('./assets-config.js');
const {
  LOGO_VARIANTS, logoVariantFiles, socialIconFiles,
  templateExportFiles, appIconFiles, assetsOutputDirs,
} = require('./derived.js');

/**
 * The FULL set of files the brand's current sources derive, exactly as the
 * write operations name them. A logo source not in the brand, or a PSD no
 * level holds, derives nothing: a removed source removes its outputs.
 * The brandmark is guaranteed by the service's setup, so the operations that
 * read it alone (social icons, app icons) always derive their set.
 *
 * @param {string} brandRoot - Absolute brand-monorepo root.
 * @param {{ env?: object }} [options] - `env` names the machine home (default `process.env`).
 * @returns {Set<string>} Paths relative to `.omega/assets/`.
 */
function derivedAssetFiles(brandRoot, { env = process.env } = {}) {
  const files = [];

  for (const rule of Object.values(PROCESSING_RULES)) {
    if (!jetpack.exists(join(brandRoot, rule.source))) {
      continue;
    }
    for (const variant of LOGO_VARIANTS) {
      files.push(...logoVariantFiles(rule, variant).map((name) => join(rule.outputDir, name)));
    }
  }

  files.push(...socialIconFiles().map((name) => join(SOCIAL_ICON_CONFIG.outputDir, name)));

  for (const [name, config] of Object.entries(TEMPLATE_CONFIG)) {
    // The PSD at the strongest level holding it is the source, the same lookup
    // the templates writer reads; a template no level holds exports nothing
    if (!levelFile(join('assets', 'templates', `${name}.psd`), { brandRoot, env })) {
      continue;
    }
    files.push(...templateExportFiles(config));
  }

  files.push(...appIconFiles().map((entry) => entry.file));

  return new Set(files);
}

/**
 * Every file under a directory, relative to it.
 *
 * @param {string} dir - Absolute directory.
 * @returns {string[]} Relative paths.
 */
function filesUnder(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory()
    ? filesUnder(join(dir, entry.name)).map((nested) => join(entry.name, nested))
    : [entry.name]));
}

/**
 * Delete the files inside the assets operations' output dirs that the brand's
 * current sources do not derive. Runs AFTER the write operations, so a file
 * this same walk just generated is already derived.
 * @param {object} args
 * @param {string} args.brandRoot - Absolute brand-monorepo root.
 * @param {string} args.outDir - The brand's `.omega/assets/`.
 * @param {boolean} [args.dryRun] - Report what would go, delete nothing.
 * @param {object} [args.env] - The env object that names the machine home (default `process.env`).
 * @returns {{ removed: string[] }} The relative paths that were strays (and,
 *   outside a dry run, are now gone).
 */
function reconcileAssets({ brandRoot, outDir, dryRun = false, env = process.env }) {
  const derived = derivedAssetFiles(brandRoot, { env });
  const removed = [];

  for (const dir of assetsOutputDirs()) {
    const base = join(outDir, dir);

    if (jetpack.exists(base) !== 'dir') {
      continue;
    }

    for (const relative of filesUnder(base)) {
      const path = join(dir, relative);

      if (derived.has(path)) {
        continue;
      }

      if (!dryRun) {
        jetpack.remove(join(base, relative));
      }
      removed.push(path);
    }
  }

  return { removed: removed.sort() };
}

module.exports = { derivedAssetFiles, reconcileAssets };
