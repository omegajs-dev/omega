/**
 * Contract-suite theme builds, one CHILD PROCESS per theme.
 *
 * Eleventy's layout cache (`@11ty/eleventy/src/LayoutCache.js`) is a MODULE
 * singleton keyed by input dir + layout key, and it outlives the Eleventy instance
 * that filled it. Built from the SAME fixture dir in one process, the first theme's
 * layouts would render every later theme's pages. A fresh process per theme reaches
 * into no Eleventy internals, and builds each theme the way a consumer does.
 *
 * This file is both halves: required, it forks; forked, it builds.
 */
const fs = require('node:fs');
const path = require('node:path');
const { fork } = require('node:child_process');
const { mkTmp, ownEnv } = require('@omega.js/web/test');

const { WEB, CLIENT_ENTRY } = require('./web-target.js');
const SITE = path.join(WEB, 'test', 'fixtures', 'contract-site');
// The fixture target's own package version — what `omega build`/`omega dev` read
// from the target root's package.json and hand to buildSite. It rides into the
// Configuration block as `version` (the client's release-tag half).
const FIXTURE_VERSION = '7.7.7';

// Each theme's output folder, this process's own.
const outDirs = new Map();

/**
 * Output dir of a theme's contract build.
 * @param {string} theme
 * @returns {string}
 */
function themeOutDir(theme) {
  if (!outDirs.has(theme)) outDirs.set(theme, mkTmp(`omega-contract-${theme}-`));
  return outDirs.get(theme);
}

/**
 * Build the contract fixture on one theme, in its own process.
 * @param {string} theme
 * @returns {Promise<object>} the buildSite result (timings, htmlCount, manifest)
 */
function buildTheme(theme) {
  return new Promise((resolve, reject) => {
    // stdout is dropped (Eleventy's per-build summary line); stderr is
    // inherited so a failing build reports its real stack. The contract pins
    // rendering in the dev shape, which the child's own env names.
    const child = fork(__filename, [theme, themeOutDir(theme)], {
      env: ownEnv({ OMEGA_ENVIRONMENT: 'development' }),
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
    let result = null;
    child.on('message', (message) => { result = message; });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0 && result) return resolve(result);
      reject(new Error(`contract build failed for ${theme} (exit ${code})`));
    });
  });
}

// The forked half: build the named theme and hand the result back.
if (require.main === module) {
  const { buildSite } = require('../../dist/build.js');
  const siteData = JSON.parse(fs.readFileSync(path.join(SITE, 'site-data.json'), 'utf8'));
  const [theme, outDir] = process.argv.slice(2);

  buildSite({
    consumerDir: SITE,
    siteData: { ...siteData, theme: { id: theme } },
    outDir,
    version: FIXTURE_VERSION,
    clientEntry: CLIENT_ENTRY,
    skipPurge: true, // purge is pinned in bundle/asset-layers.test.js; contract pins rendering
  }).then((result) => process.send(result));
}

module.exports = { buildTheme, themeOutDir, SITE, FIXTURE_VERSION };
