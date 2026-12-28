/**
 * client-config.js: the cuts of a resolved config that leave the build, each baked as
 * `OMEGA_BUILD_JSON.config`: `clientConfig` for a browser (web, desktop's renderer, the
 * extension), `mainConfig` for a desktop app's main process and preload. The schema's
 * `CLIENT_SECTIONS` and `MAIN_SECTIONS` say which sections ride, the list below says
 * which BUILD FACTS ride beside them, and nothing else leaves the build.
 *
 * A secret-shaped key in a section about to ship THROWS, never filters. A value a build
 * is SANCTIONED to bake (`publicAtRest`) is added by that build after this gate.
 * The contract: docs/shared/config.md § The browser subset.
 */

const { appsSentFrom } = require('./apple-apps.js');
const { CLIENT_SECTIONS, MAIN_SECTIONS } = require('./schema.js');
const { setAtPath } = require('./defaults.js');
const { getAtPath } = require('./paths.js');
const { findSecretKeys } = require('./secrets.js');
const { resolveWinbackOffer } = require('./winback.js');
const { PAYMENT_PROVIDERS } = require('./payment-providers.js');
const { ANALYTICS_PROVIDERS } = require('./analytics-providers.js');

// The per-build facts a surface composes ON TOP of the resolved config before baking it.
// Nothing authors them in omega.json5. `runtime` is 'web' | 'browser-extension' |
// 'electron', `target` is the target's NAME, `backend` says whether the brand declares a
// backend target, and `dev` is the local stack's resolved map, in development builds only.
const CLIENT_FACT_KEYS = ['runtime', 'environment', 'version', 'buildTime', 'target', 'url', 'backend', 'dev'];

/**
 * Copy exactly `paths` out of a section (dot-paths, deep).
 * @param {*} section - the resolved section value.
 * @param {string[]} paths - dot-paths inside it.
 * @returns {object|undefined} the picked sub-tree, or undefined when it is empty.
 */
function pickPaths(section, paths) {
  const picked = {};

  for (const path of paths) {
    const value = getAtPath(section, path);
    if (value !== undefined) setAtPath(picked, path, value);
  }

  return Object.keys(picked).length ? picked : undefined;
}

/**
 * The build facts of a resolved config and the sections a list lets through.
 * @param {object} [resolved] - a resolved config, with this build's facts composed onto it.
 * @param {object} sections - section → `true` (whole) or its dot-paths, as CLIENT_SECTIONS is written.
 * @returns {object} the cut, its values still the resolved config's own.
 * @throws {Error} when a section that is about to ship carries a secret-shaped key.
 */
function cutConfig(resolved, sections) {
  const source = resolved || {};
  const cut = {};

  for (const key of CLIENT_FACT_KEYS) {
    if (key in source) cut[key] = source[key];
  }

  for (const [section, rule] of Object.entries(sections)) {
    if (!(section in source)) continue;

    const value = rule === true ? source[section] : pickPaths(source[section], rule);
    if (value === undefined) continue;

    cut[section] = value;
  }

  // A secret in here is not a value to drop: it is a config that should never
  // have loaded, so it fails the build at the one place that would have
  // published it.
  const secrets = findSecretKeys(cut);
  if (secrets.length) {
    throw new Error(
      `[@omega.js/config] refusing to bake a config carrying secret-shaped keys: ${secrets.join(', ')}. `
      + 'Secrets live in .env, never in config/omega.json5 (docs/shared/config.md).',
    );
  }

  return cut;
}

/**
 * A cut as it is baked, never an alias of the resolved config, which a later build step can
 * still mutate. A JSON round trip and not structuredClone: a page's config arrives through a
 * template data cascade that hangs functions and accessors off it, and those drop out here
 * rather than crashing the build.
 * @param {object} cut - cutConfig()'s answer.
 * @returns {object}
 */
function plainCopy(cut) {
  return JSON.parse(JSON.stringify(cut));
}

/**
 * The subset of a resolved config a browser may see.
 * @param {object} [resolved] - a resolved config (build.getConfig() output),
 *   with this build's facts composed onto it.
 * @returns {object} the blob every browser surface bakes as OMEGA_BUILD_JSON.config.
 * @throws {Error} when a section that is about to ship carries a secret-shaped key.
 */
function clientConfig(resolved) {
  const client = cutConfig(resolved, CLIENT_SECTIONS);

  // The browser is handed the RESOLVED winback offer and the provider
  // capability table, so the dialog and the coupon, and the checkout's buttons
  // and the backend's refusals, can never disagree. The section decides, not its
  // cut: one that holds nothing a page reads still gets both.
  if (resolved?.payment) {
    client.payment = { ...client.payment, winback: resolveWinbackOffer(client.payment), capabilities: PAYMENT_PROVIDERS };
  }

  // The analytics provider rows ride ALWAYS: they are provider facts, not brand
  // settings, so a brand with no analytics section still reads them.
  client.analytics = { ...client.analytics, capabilities: ANALYTICS_PROVIDERS };

  return plainCopy(client);
}

/**
 * Two section lists as one: a section on both keeps every sub-path either names.
 * @param {object} one - A list, as CLIENT_SECTIONS is written.
 * @param {object} other - The other one.
 * @returns {object} The list of both.
 */
function bothSections(one, other) {
  const both = { ...one, ...other };

  for (const section of Object.keys(other).filter((name) => name in one)) {
    both[section] = one[section] === true || other[section] === true ? true : [...one[section], ...other[section]];
  }

  return both;
}

/**
 * The `certificates` section a desktop app is packed with: the apps this one sends to, with
 * nothing of how each is registered and no app that only a backend sends to.
 * @param {object} config - The resolved config.
 * @returns {object|undefined} undefined when it sends to none.
 */
function sentFromDesktop(config) {
  const apps = appsSentFrom(config, 'desktop').map(({ bundleId, push }) => ({ bundleId, push, pushFrom: ['desktop'] }));

  return apps.length > 0 ? { providers: { apple: { apps } } } : undefined;
}

/**
 * The subset of a resolved config a desktop app's main process and preload are baked with: a
 * page's sections and the main process's own. No provider table and no resolved offer beside
 * them: only a page reads those, and the app's start refuses a key the schema does not declare.
 * @param {object} [resolved] - as clientConfig() takes it.
 * @returns {object} the blob the two node bundles bake as OMEGA_BUILD_JSON.config.
 * @throws {Error} when a section that is about to ship carries a secret-shaped key.
 */
function mainConfig(resolved) {
  const source = { ...resolved, certificates: sentFromDesktop(resolved) };

  return plainCopy(cutConfig(source, bothSections(CLIENT_SECTIONS, MAIN_SECTIONS)));
}

module.exports = { clientConfig, mainConfig, CLIENT_FACT_KEYS };
