/**
 * build-json: the ONE composer and the ONE writer of `OMEGA_BUILD_JSON`, the
 * snapshot every browser surface reads: a single `build.js` at the artifact's
 * web root that every shell loads with one script tag and every worker with one
 * `importScripts` line.
 *
 * Desktop's main and preload bundles do not read it: they are NODE and carry
 * `mainConfig`'s cut of the resolved config in their own bundle.
 */

const jetpack = require('fs-jetpack');
const { clientConfig } = require('@omega.js/config');

// The wrapper's `mode`, one shape on every surface: `build` is false on a dev or
// watch run, `publish` says whether the build publishes. A surface's own extra
// verdicts (desktop's `server`) never reach the artifact.
const MODE_KEYS = ['environment', 'build', 'publish'];

/**
 * Compose the snapshot a browser artifact carries.
 * @param {object} input
 * @param {object} input.config - the target's resolved omega.json5.
 * @param {object} input.pkg - the project package (`{ name, version, … }`), the wrapper's `package`.
 * @param {object} input.mode - `{ environment, build, publish }`.
 * @param {object} input.license - the build's license stamp.
 * @param {object} input.facts - the build facts that ride on the config (`runtime`, `environment`, `version`, `buildTime`, `target`, `backend`, `dev`).
 * @returns {object} `{ config, package, mode, license, builtAt }`.
 * @throws {Error} when `mode` is missing one of its three keys: a half-stated verdict is a build bug, never a default.
 */
function composeBuildJson({ config, pkg, mode, license, facts }) {
  const missing = MODE_KEYS.filter((key) => !(mode && key in mode));
  if (missing.length) {
    throw new Error(
      `[@omega.js/devkit] OMEGA_BUILD_JSON needs a mode carrying ${MODE_KEYS.join(', ')}, missing: ${missing.join(', ')}.`,
    );
  }

  return {
    config: clientConfig({ ...config, ...facts }),
    package: pkg,
    mode: { environment: mode.environment, build: mode.build, publish: mode.publish },
    license,
    builtAt: new Date().toISOString(),
  };
}

/**
 * The text of the `build.js` file every surface writes.
 *
 * `self` is the one global name that answers in a window and in a worker alike.
 * The `dev` map is its OWN statement because `omega dev` REWRITES that line per
 * request, so a served page gets the map of the stack running right now. A build
 * with no local stack writes `null`.
 * @param {object} buildJson - composeBuildJson()'s answer.
 * @returns {string} the file text.
 */
function buildJsSource(buildJson) {
  const { dev = null, ...config } = buildJson.config || {};

  return `self.OMEGA_BUILD_JSON = ${JSON.stringify({ ...buildJson, config })};\n`
    + `self.OMEGA_BUILD_JSON.config.dev = ${JSON.stringify(dev)};\n`;
}

/**
 * Write `<webRoot>/build.js`.
 * @param {string} webRoot - the artifact's web root (what `/` resolves to for its pages).
 * @param {object} buildJson - composeBuildJson()'s answer.
 * @returns {string} the path written.
 */
function writeBuildJs(webRoot, buildJson) {
  const file = jetpack.path(webRoot, 'build.js');
  jetpack.write(file, buildJsSource(buildJson));

  return file;
}

module.exports = { composeBuildJson, buildJsSource, writeBuildJs, MODE_KEYS };
