/**
 * The project's built extension, as the boot layer loads it: `bootFacts` finds
 * it once per run (the verb writes the answer to the run's facts), and
 * `launchBuilt` opens a Chrome with it loaded unpacked, answering the loaded
 * extension's facts. An `inApp('boot', { view })` call and `extension()` both launch through it.
 */

const path  = require('path');
const fs    = require('fs');
const { closeChrome } = require('@omega.js/devkit/test/browser');
const { chromeArgs } = require('@omega.js/devkit/test/offline-args');
const { launchChrome, waitForTarget } = require('./helpers.js');
const { readBakedBuildJson } = require('../../gulp/tasks/utils/build-json.js');

// The bundled fixture extension: the package's own run boots it.
const FIXTURE_PROJECT = path.join(__dirname, '..', 'fixtures', 'consumer-extension');

// An extension Chrome refuses never gets here: launchChrome fails with Chrome's own reason.
const NO_TARGET = 'Chrome accepted the extension, but no chrome-extension target appeared in time: its manifest names no background.service_worker and it opened no page, or its worker was slow to start.';

/**
 * Locate the Chrome-loadable build of the consumer extension, in order:
 * OMEGA_TEST_BOOT_DIR (a full override), `<projectRoot>/packaged/chrome/raw`
 * (what "Load unpacked" takes), then `<projectRoot>/dist` (non-standard pipelines).
 * A directory qualifies only when its manifest is STRICT JSON, so an unbuilt
 * project skips rather than loading the JSON5 source; an explicitly NAMED
 * directory is no fallback, and a JSON5 manifest there is an error.
 * @param {string} projectRoot - the consumer project root (OMEGA_TEST_BOOT_PROJECT wins)
 * @param {object} [options]
 * @param {object} [options.env] - the environment naming the two overrides (default: process.env)
 * @returns {{effectiveRoot: string, dir: string|null, manifestPath: string|null, candidates: string[], rejected: object[], error: Error|null, errorPath: string|null}}
 */
function resolveBootDir(projectRoot, { env = process.env } = {}) {
  const effectiveRoot = env.OMEGA_TEST_BOOT_PROJECT
    ? path.resolve(env.OMEGA_TEST_BOOT_PROJECT)
    : projectRoot;

  const override = env.OMEGA_TEST_BOOT_DIR ? path.resolve(env.OMEGA_TEST_BOOT_DIR) : null;

  const candidates = [];
  if (override) candidates.push(override);
  candidates.push(path.join(effectiveRoot, 'packaged', 'chrome', 'raw'));
  candidates.push(path.join(effectiveRoot, 'dist'));

  const rejected = [];

  for (const dir of candidates) {
    const manifestPath = path.join(dir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) continue;

    try {
      JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch (e) {
      if (dir === override) {
        return { effectiveRoot, dir: null, manifestPath: null, candidates, rejected, error: e, errorPath: manifestPath };
      }
      rejected.push({ dir, manifestPath, error: e });
      continue;
    }

    return { effectiveRoot, dir, manifestPath, candidates, rejected, error: null, errorPath: null };
  }

  return { effectiveRoot, dir: null, manifestPath: null, candidates, rejected, error: null, errorPath: null };
}

/**
 * Why the boot layer cannot run, or null when it can.
 * @param {object} discovery - resolveBootDir()'s result.
 * @returns {{skip?: string, error?: string}|null} A skip reason, a failure's message, or null.
 */
function bootBlocker(discovery) {
  // An explicitly named OMEGA_TEST_BOOT_DIR is a decision, not a fallback: a broken manifest there fails.
  if (discovery.error) {
    return { error: `${discovery.errorPath} is not strict JSON (Chrome refuses comments, trailing commas and single quotes: ${discovery.error.message}). OMEGA_TEST_BOOT_DIR names this directory: point it at a packaged/<browser>/raw/ output, or unset it and run \`npm run build\`.` };
  }
  if (!discovery.dir) {
    const rejected = discovery.rejected.map((r) => `; ${r.manifestPath} is not strict JSON (the JSON5 source Chrome refuses)`).join('');
    return { skip: `no built extension: no strict-JSON manifest.json in ${discovery.candidates.join(', ')}${rejected}; run \`npm run build\` first` };
  }
  return null;
}

/**
 * The build a run loads. One that `npm start` left says development, and its pages would
 * show the DEV tab over what a suite clicks. So the run takes a copy that says testing, in
 * `.omega/test-app/`, as the desktop's boot app. An OMEGA_TEST_BOOT_DIR is taken as it is.
 * @param {object} discovery - resolveBootDir()'s result, a found build.
 * @param {object} env - the environment naming the override.
 * @returns {{dir: string, manifestPath: string}}
 */
function testBuild({ effectiveRoot, dir, manifestPath }, env) {
  const snapshot = path.join(dir, 'build.js');

  if (env.OMEGA_TEST_BOOT_DIR || !fs.existsSync(snapshot) || readBakedBuildJson(snapshot).config.environment !== 'development') {
    return { dir, manifestPath };
  }

  const copy = path.join(effectiveRoot, '.omega', 'test-app');
  fs.rmSync(copy, { recursive: true, force: true });
  fs.cpSync(dir, copy, { recursive: true });
  fs.appendFileSync(path.join(copy, 'build.js'), "self.OMEGA_BUILD_JSON.config.environment = 'testing';\n");

  return { dir: copy, manifestPath: path.join(copy, 'manifest.json') };
}

/**
 * The built extension of one run, as the run's facts carry it (`boot`): the project
 * it belongs to and where it is, or why the boot layer skips (`skip`) or fails (`error`),
 * and the Chrome switches its launch adds (`args`): `chromeArgs(env)` from devkit's
 * `@omega.js/devkit/test/offline-args`, OFFLINE_ARGS (exported there), none in extended mode.
 * @param {string} projectRoot - The target root.
 * @param {object} [options]
 * @param {object} [options.env] - the environment naming the overrides and TEST_EXTENDED_MODE (default: process.env)
 * @returns {{boot: ({projectRoot: string, dir: string, manifestPath: string}|{skip: string}|{error: string}) & {args: string[]}}}
 */
function bootFacts(projectRoot, { env = process.env } = {}) {
  const discovery = resolveBootDir(projectRoot, { env });
  const found = bootBlocker(discovery) || { projectRoot: discovery.effectiveRoot, ...testBuild(discovery, env) };
  return { boot: { ...found, args: chromeArgs(env) } };
}

/**
 * The loaded extension's facts. Most MV3 extensions have a service worker; one
 * without shows a chrome-extension target only while a page of its own is open.
 * @param {object} browser - Puppeteer Browser.
 * @param {string} manifestPath - The loaded manifest.json.
 * @returns {Promise<{id: string, manifest: object, popupUrl: string|null, optionsUrl: string|null}>}
 */
async function loadedExtension(browser, manifestPath) {
  const swTarget = await waitForTarget(browser, (t) => t.type() === 'service_worker' && t.url().startsWith('chrome-extension://'), 5000);
  const target = swTarget || browser.targets().find((t) => t.url().startsWith('chrome-extension://'));
  if (!target) throw new Error(NO_TARGET);

  const id = target.url().split('/')[2];
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const popupRel = (manifest.action && manifest.action.default_popup) || null;
  const optionsRel = (manifest.options_ui && manifest.options_ui.page) || manifest.options_page || null;
  return {
    id,
    manifest,
    popupUrl: popupRel ? `chrome-extension://${id}/${popupRel}` : null,
    optionsUrl: optionsRel ? `chrome-extension://${id}/${optionsRel}` : null,
  };
}

/**
 * Launch Chrome with the built extension loaded, answering the browser and the
 * loaded extension's facts; a load that fails closes the Chrome it launched.
 * @param {object} puppeteer - The puppeteer module.
 * @param {{dir: string, manifestPath: string, args?: string[]}} boot - The run's built extension, and any Chrome switches its launch adds.
 * @returns {Promise<{browser: object, loaded: {id: string, manifest: object, popupUrl: string|null, optionsUrl: string|null}}>}
 */
async function launchBuilt(puppeteer, boot) {
  const browser = await launchChrome(puppeteer, boot.dir, boot.args);
  try {
    return { browser, loaded: await loadedExtension(browser, boot.manifestPath) };
  } catch (e) {
    await closeChrome(browser);
    throw e;
  }
}

module.exports = { bootFacts, launchBuilt, FIXTURE_PROJECT };
