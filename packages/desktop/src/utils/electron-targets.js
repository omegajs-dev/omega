// The esbuild targets the three bundles compile to, read from the PINNED Electron binary
// itself: a hand-kept Electron to Node/Chromium table drifts on every release, and the
// releases feed (electron-node-version.js) needs a network a build must never need.
//
// `ELECTRON_RUN_AS_NODE` runs the binary as plain Node: no window, no dock icon, no focus
// stolen. One spawn per build, memoized per binary path.

// A binary that cannot be run is an EXPECTED external condition, not a broken
// invariant (a CI job with ELECTRON_SKIP_BINARY_DOWNLOAD has no executable). It
// gets `null` targets: the node pair keeps esbuild's default, the renderer
// devkit's browser floor, and a warn line says so, never an invented version.

const { execFileSync } = require('child_process');
const { BROWSER_TARGET } = require('@omega.js/devkit/browser-floor');

const cache = new Map();

/**
 * The pinned Electron's own Node and Chromium versions, as esbuild targets.
 * @param {string} binary - path to the Electron executable (`require('electron')`)
 * @param {object} [options]
 * @param {object} [options.logger] - logger with `warn` (a failed probe explains itself)
 * @param {object} [options.env] - the environment the binary runs in (default: process.env)
 * @returns {{ node: string|null, chrome: string|null, electron: string|null }} esbuild target strings
 */
module.exports = function electronTargets(binary, { logger, env = process.env } = {}) {
  if (cache.has(binary)) return cache.get(binary);

  let targets = { node: null, chrome: null, electron: null };

  try {
    const output = execFileSync(binary, ['-p', 'JSON.stringify(process.versions)'], {
      encoding: 'utf8',
      env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 60000,
    });
    // The LAST line, not the whole output: Electron writes its own diagnostics
    // to stdout before running the script (a GPU or sandbox notice on Linux, a
    // Squirrel line on Windows), and `-p` prints the value last. Parsing the
    // whole buffer would fail on exactly the machines that talk the most.
    const versions = JSON.parse(output.trim().split('\n').pop());
    targets = {
      // Node takes the full version (esbuild reads `node24.18.0`); Chromium
      // ships four parts and esbuild reads at most three, so it takes the major
      // — which is the only part a syntax floor turns on anyway.
      node: versions.node ? `node${versions.node}` : null,
      chrome: versions.chrome ? `chrome${versions.chrome.split('.')[0]}` : null,
      electron: versions.electron || null,
    };
  } catch (e) {
    // Called ON the logger, never as a detached reference: the devkit Logger
    // reads its `[@omega.js/<package>:<module>]` tag off `this`, so a bare
    // `const warn = logger.warn` prints `[undefined:undefined]`.
    if (logger) {
      logger.warn(`Could not read the Electron runtime versions from ${binary} (${e.message}): main and preload compile with no syntax floor, the renderer to the ${BROWSER_TARGET} browser floor.`);
    }
  }

  cache.set(binary, targets);
  return targets;
};
