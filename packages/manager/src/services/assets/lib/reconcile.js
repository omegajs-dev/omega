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
 * write operations name them. Every source resolves at the strongest level
 * holding it, the writers' own lookup, and one no level holds derives nothing:
 * a removed source removes its outputs. The brandmark is guaranteed by the
 * service's setup, so the operations reading it alone always derive their set.
 *
 * @param {string} brandRoot - Absolute brand-monorepo root.
 * @param {{ companyRoot?: string|null, env?: object }} [options] - The two levelFile reads the company level from.
 * @returns {Set<string>} Paths relative to `.omega/assets/`.
 */
function derivedAssetFiles(brandRoot, { companyRoot, env = process.env } = {}) {
  const files = [];

  for (const rule of Object.values(PROCESSING_RULES)) {
    if (!levelFile(rule.source, { brandRoot, companyRoot, env })) {
      continue;
    }
    for (const variant of LOGO_VARIANTS) {
      files.push(...logoVariantFiles(rule, variant).map((name) => join(rule.outputDir, name)));
    }
  }

  files.push(...socialIconFiles().map((name) => join(SOCIAL_ICON_CONFIG.outputDir, name)));

  for (const [name, config] of Object.entries(TEMPLATE_CONFIG)) {
    if (!levelFile(join('assets', 'templates', `${name}.psd`), { brandRoot, companyRoot, env })) {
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
 * @param {string|null} [args.companyRoot] - The company tree, as levelFile takes it.
 * @param {string} args.outDir - The brand's `.omega/assets/`.
 * @param {boolean} [args.dryRun] - Report what would go, delete nothing.
 * @param {object} [args.env] - The env object that names the machine home (default `process.env`).
 * @returns {{ removed: string[] }} The strays' relative paths, gone outside a dry run.
 */
function reconcileAssets({ brandRoot, companyRoot, outDir, dryRun = false, env = process.env }) {
  const derived = derivedAssetFiles(brandRoot, { companyRoot, env });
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
