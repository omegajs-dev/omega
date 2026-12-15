/**
 * Per-run output: `.omega/runs/{ts}.json`, one run's transient counts, flags and
 * errors, for post-mortem debugging.
 *
 * No fact belongs here: a provisioned one lands in config/omega.json5, a secret
 * in .env, and a derived one is re-read from its platform. `.omega/state.json`
 * is `@omega.js/devkit/deploy-record`'s, written by nothing here.
 */

const { join } = require('node:path');
const { writeJson } = require('@omega.js/devkit/write-json');

/**
 * Persist one run's transient output to .omega/runs/{timestamp}.json —
 * failures, counts, and per-service flags for post-mortem debugging.
 *
 * @param {string} brandRoot - Brand-monorepo root
 * @param {string} runTimestamp - Filesystem-safe ISO timestamp for this process
 * @param {string} brandId - Brand ID
 * @param {Array<{ service, status, output, error }>} services - Per-service results
 */
function writeRunOutput(brandRoot, runTimestamp, brandId, services) {
  const runFile = join(brandRoot, '.omega', 'runs', `${runTimestamp}.json`);
  writeJson(runFile, {
    timestamp: new Date().toISOString(),
    brandId,
    services,
  });
}

module.exports = { writeRunOutput };
