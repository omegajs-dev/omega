// Libraries
const build = require('../../build.js');
const logger = build.logger('publish');
const chromeLogger = build.logger('publish:chrome');
const firefoxLogger = build.logger('publish:firefox');
const edgeLogger = build.logger('publish:edge');
const argv = build.getArguments();
const { series } = require('gulp');
const jetpack = require('fs-jetpack');
const path = require('path');
const { hearStop } = require('@omega.js/devkit/stop-signals');
const { startProgram, askedToStop } = require('@omega.js/devkit/start-program');
const { amoMetadata } = require('./utils/amo.js');
const { listingId, listingConfigPath } = require('../../lib/listings.js');
const { FORMATS, missingEnvKeys } = require('@omega.js/config');
const { shipPlan, shipKeyRefusal, listingPaths, listingManualStep } = require('@omega.js/devkit/ship-plan');
const { writeJson } = require('@omega.js/devkit/write-json');

// Load package
const project = build.getPackage('project');

// Helper to parse browser filter from --browser flag or OMEGA_BROWSER env var
// Returns array of browser names to publish to, or null for all
function getBrowserFilter() {
  // Check env var first (works across npm && chains), then CLI arg
  const browser = process.env.OMEGA_BROWSER || argv.browser;

  // If true or undefined, publish to all
  if (browser === true || browser === undefined) {
    return null;
  }

  // If false, publish to none
  if (browser === false) {
    return [];
  }

  // If string, parse comma-separated list
  if (typeof browser === 'string') {
    return browser.split(',').map((b) => b.trim().toLowerCase());
  }

  return null;
}

// Paths per BUILD: two of them, `chrome` and `firefox`, named in OMEGA's
// browser vocabulary. Edge publishes the chrome build, so it has no path of its
// own.
const PATHS = {
  chrome: {
    zip: path.join(process.cwd(), 'packaged', 'chrome', 'extension.zip'),
    raw: path.join(process.cwd(), 'packaged', 'chrome', 'raw'),
  },
  firefox: {
    zip: path.join(process.cwd(), 'packaged', 'firefox', 'extension.zip'),
    raw: path.join(process.cwd(), 'packaged', 'firefox', 'raw'),
  },
};

// The store tools npx runs, each at the ONE version its lane was proved on: a
// tool's new release changes a publish only when the version here moves.
const STORE_TOOLS = {
  chrome: 'chrome-webstore-upload-cli@4.0.2',
  firefox: 'web-ext@10.7.0',
};

// Which BUILD each store uploads. Two builds, three stores: edge ships the
// chrome artifact, which is also the release asset its manual step names.
const BUILD = { chrome: 'chrome', firefox: 'firefox', edge: 'chrome' };

// The release asset a build is uploaded under (publishToGitHubRelease's name),
// so a manual step can point at a file that is already published.
function releaseAsset(browser) {
  return `extension-${BUILD[browser]}.zip`;
}

// This extension target's NAME (its folder under targets/), which is what a
// listing id is declared under in the brand config. A standalone project
// answers `extension`, the same fallback the release upload takes.
function targetName() {
  const { targetNameFromDir } = require('@omega.js/config');

  return targetNameFromDir(process.cwd()) || 'extension';
}

// The resolved config a lane was handed, else the consumer's, read in the lane's `env`.
function resolveConfig({ config, env }) {
  return config || build.getConfig({ env });
}

// The step a human has before a store can take an upload, or null when it can.
// Chrome and Edge assign what their `listing` names, so nothing here can mint it.
// Firefox's is empty: the manifest's gecko id addresses AMO.
function listingStep(config, browser, target) {
  const { label, console: consoleUrl, listing } = FORMATS.extension[browser].store;
  const { missing } = listingPaths(config, target, listing);

  return missing.length > 0 ? listingManualStep({ label, console: consoleUrl, paths: missing, asset: releaseAsset(browser) }) : null;
}

// What a store lane addresses its upload with, or a refusal with that same step.
function requireListing(config, browser) {
  const step = listingStep(config, browser, targetName());
  if (step) throw new Error(step);

  return config.listings[browser];
}

// The stores this task can talk to, for DISPLAY only: storeLanes below decides
// which ones ship. Names and console pages come from @omega.js/config's format
// table, the one the manage walk reads too. Brave installs from the Chrome Web
// Store, so it is a note, never a lane.
const STORES = {
  chrome: {
    name: FORMATS.extension.chrome.store.label,
    submitUrl: FORMATS.extension.chrome.store.console,
    apiUrl: 'https://developer.chrome.com/docs/webstore/using_webstore_api/',
  },
  firefox: {
    name: FORMATS.extension.firefox.store.label,
    submitUrl: FORMATS.extension.firefox.store.console,
    apiUrl: 'https://addons.mozilla.org/developers/addon/api/key/',
  },
  edge: {
    name: FORMATS.extension.edge.store.label,
    submitUrl: FORMATS.extension.edge.store.console,
    apiUrl: 'https://learn.microsoft.com/en-us/microsoft-edge/extensions-chromium/publish/api/using-addons-api',
  },
  brave: {
    name: 'Brave (via Chrome Web Store)',
    submitUrl: FORMATS.extension.chrome.store.console,
    apiUrl: null,
    note: 'Brave uses Chrome Web Store directly. Publishing to Chrome makes extension available in Brave.',
  },
};

/**
 * Which stores this publish uploads to, and which are left to a human. The
 * brand's DECLARATION is the switch, so a missing developer key refuses; a
 * missing listing becomes a manual step, since only a human can create one.
 * @param {object} [options]
 * @param {object} [options.config] - Resolved config (default: the consumer's).
 * @param {object} [options.env] - Env map (default: process.env).
 * @param {string} [options.target] - Target name (default: this target's folder).
 * @param {string[]} [options.browsers] - The `--browser` filter, when one was passed.
 * @returns {{ publish: string[], manual: string[] }} Browsers, and printable manual steps.
 * @throws {Error} When a declared store has no developer key.
 */
function storeLanes(options) {
  options = options || {};

  const { env = process.env } = options;
  const config = resolveConfig(options);
  const target = options.target || targetName();

  const stores = shipPlan(config, 'extension')
    .filter((entry) => entry.kind === 'store')
    .filter((entry) => !options.browsers || options.browsers.includes(entry.platform));

  // The config's OWN requirements first: a half set publishes nothing. Each row
  // names the store that needs it, so a `--browser` run owes only its stores'.
  const chosen = new Set(stores.map((store) => store.path));
  const missing = missingEnvKeys(config, env, { target: 'extension', verb: 'publish' })
    .filter((row) => chosen.has(row.path));
  if (missing.length > 0) {
    throw new Error(shipKeyRefusal(missing));
  }

  const publish = [];
  const manual = [];

  for (const store of stores) {
    const step = listingStep(config, store.platform, target);

    if (step) manual.push(step);
    else publish.push(store.platform);
  }

  return { publish, manual };
}

// Main publish task. Gulp hands a task its callback alone, so it and the filter above
// read process.env itself.
async function publish(complete) {
  // Check if publish mode is enabled
  if (!process.env.OMEGA_IS_PUBLISH) {
    logger.log('Skipping publish (OMEGA_IS_PUBLISH not set)');
    return complete();
  }

  // A stop heard from here on lets each upload finish, and nothing after it starts. One that came
  // during the build, whose command waits for this run, is asked for before anything is sent.
  const stop = hearStop();
  const goOn = async () => {
    if (askedToStop()) throw new Error('Asked to stop: nothing further was published.');
    await stop.throwIfAsked();
  };
  await goOn();

  // Log
  logger.log('Starting publish...');

  // Check if zips exist for each target
  const missingZips = Object.entries(PATHS)
    .filter(([, paths]) => !jetpack.exists(paths.zip))
    .map(([target]) => target);

  if (missingZips.length > 0) {
    logger.error(`Extension zips not found for: ${missingZips.join(', ')}. Run build first.`);
    return complete();
  }

  // Log version
  logger.log(`Publishing version ${project.version}`);

  // The GitHub release goes FIRST, so a store lane that refuses or fails below
  // never leaves the release repo empty. The manual step below also needs it:
  // the zip a human uploads by hand is the one published here.
  await publishToGitHubRelease();

  // Get browser filter from --browser flag
  const browserFilter = getBrowserFilter();

  // Log filter if applied
  if (browserFilter) {
    logger.log(`Browser filter: ${browserFilter.join(', ') || 'none'}`);
  }

  // What the DECLARATION says ships, minus the stores whose listing a human
  // still has to create. A declared store with no developer key throws here,
  // before a single upload.
  const lanes = storeLanes({ browsers: browserFilter });

  for (const step of lanes.manual) {
    logger.warn(step);
  }

  const enabledStores = lanes.publish;

  if (enabledStores.length === 0) {
    if (browserFilter && browserFilter.length > 0 && lanes.manual.length === 0) {
      logger.error(`No matching stores for --browser=${browserFilter.join(',')}. Available: chrome, firefox, edge`);
      throw new Error(`No matching stores for --browser=${browserFilter.join(',')}`);
    }

    // Every declared store is waiting on a human (or the brand declared none):
    // the zips are on the release either way, so this is a finished run.
    logger.log('No store to publish to: every declared store is waiting on a listing, or this brand declares none.');
    return complete();
  }

  // A stop that came while the release uploads above blocked comes ahead of the stores
  await goOn();

  logger.log(`Publishing to: ${enabledStores.join(', ')}`);

  await publishStores(enabledStores, { stop });
  stop.unhear();

  // Log
  logger.log('');
  logger.log('Publish finished!');

  // Complete
  return complete();
}

// An error line as node prints it, without its wrapping: one with no stack stands in
// brackets, and one with a cause or fields of its own opens a block.
function errorWords(line) {
  return line.replace(/ \{$/, '').replace(/^\[(\w*Error:.*?)\]?$/, '$1');
}

/**
 * The one line a failed store prints on its table row and in the task's throw.
 * A store that already holds this version is a FAILED publish, never a pass:
 * the code did not land. Any other rejection keeps the store's own words: the
 * line that states the error, else the last one a human reads (no npm error,
 * JSON body or stack frame), else the first. Never a progress line, never a link.
 * @param {string} store - The store key (`chrome`, `firefox`, `edge`).
 * @param {string} message - The store lane's error message.
 * @returns {string} The reason line.
 */
function failureReason(store, message) {
  // AMO's answer to a republish: `{"version": ["Version 0.0.4 already exists."]}`
  if (/Version \S+ already exists/.test(message)) {
    return `version ${project.version} already exists on ${STORES[store].name}. Bump version in package.json and deploy again.`;
  }

  // No line that says why: a progress line, a bare link, npm's own warnings
  const lines = message.split('\n').map((line) => line.trim())
    .filter((line) => line && !/^(Fetching|Uploading|Publishing)\b.*\.\.\.$|^https?:\/\/\S+$|^npm (warn|notice)\b/.test(line));
  const isHuman = (line) => /\p{L}/u.test(line) && !/^npm error\b|^[{}[\]"]|^at /.test(line);

  // web-ext and node say `<Name>Error:`, and chrome-webstore-upload-cli puts the store's words
  // behind a cross, its own advice below them. Words that open on a line break leave it alone.
  const stated = lines.findIndex((line) => /^(❌|\[?\w*Error:)/.test(line));
  if (stated !== -1) {
    const below = lines.slice(stated + 1);
    const words = errorWords(lines[stated]).replace(/^❌\s*/, '');
    const reason = /^(\w*Error:|https?:\/\/\S+)?$/.test(words) ? below.find(isHuman) : words;
    const cause = below.find((line) => line.startsWith('[cause]: '));
    if (reason) return cause ? `${reason} (${errorWords(cause.replace('[cause]: ', ''))})` : reason;
  }

  // The answer an upload got, which node prints on one line or one line a key
  const answer = message.match(/\buploadState: '?\w+'?/);
  if (answer) return answer[0];

  return lines.filter(isHuman).pop() || lines.find((line) => /\p{L}/u.test(line) && !/^\[?\w*Error:$/.test(line)) || 'the tool gave no reason';
}

/**
 * Publish to each store in parallel, print the store table, and fail the task
 * when any store rejected the upload.
 *
 * @param {string[]} stores - The store lanes to publish to (storeLanes().publish).
 * @param {object} [options] - Passed straight to each store lane (`config`, `env`, `executeFn`, `stop`).
 * @returns {Promise<void>}
 * @throws {Error} When any store failed.
 */
async function publishStores(stores, options) {
  const publishers = { chrome: publishToChrome, firefox: publishToFirefox, edge: publishToEdge };

  // Track results
  const results = {
    success: [],
    failed: [],
  };

  // Run publish tasks in parallel
  const publishTasks = stores.map(async (store) => {
    try {
      await publishers[store](options);
      logger.log(`[${store}] Published successfully`);
      results.success.push(store);
    } catch (e) {
      logger.error(`[${store}] Publish failed: ${e.message}`);
      results.failed.push({ store, reason: failureReason(store, e.message) });
    }
  });

  await Promise.all(publishTasks);

  // Log completion and show all store URLs
  logger.log('');
  logger.log('Store URLs:');
  Object.entries(STORES).forEach(([key, store]) => {
    const failure = results.failed.find((entry) => entry.store === key);
    let status = '○ Manual';
    if (results.success.includes(key)) {
      status = '✓ Published';
    } else if (failure) {
      status = `✗ Failed: ${failure.reason}`;
    } else if (store.note) {
      status = `○ ${store.note.split('.')[0]}`; // First sentence of note
    }
    logger.log(`  ${store.name}: ${status}`);
    logger.log(`    Submit: ${store.submitUrl}`);
    if (store.apiUrl) {
      logger.log(`    API:    ${store.apiUrl}`);
    }
  });

  // Throw error if any failed
  if (results.failed.length > 0) {
    throw new Error(`Publish failed for ${results.failed.map((entry) => `${entry.store}: ${entry.reason}`).join('; ')}`);
  }
}

/**
 * Upload the built zips to the brand's ONE public releases repo, where the
 * site's download links point (docs/extension/publishing.md). The tag carries the
 * target name, and each zip is copied to a per-browser name, the asset's own.
 * @param {object} [options]
 * @param {object} [options.config] - Resolved config (default: the consumer's).
 * @param {string} [options.version] - Version to tag (default: the project's).
 * @param {string} [options.target] - Target name (default: this target's folder, else `extension`).
 * @param {object} [options.env] - The environment `gh` runs in, its GITHUB_SHA the commit named (default: process.env).
 * @param {function} [options.execFn] - Injectable `gh` exec (tests).
 * @returns {Promise<{ repo: string, tag: string, assets: string[] }>} What was published.
 */
async function publishToGitHubRelease(options) {
  options = options || {};

  const { gh } = require('@omega.js/devkit/github-repo');
  const { releasesRepo, repoMissing, targetNameFromDir } = require('@omega.js/config');

  const { env = process.env } = options;
  const releases = releasesRepo(resolveConfig(options));

  // Half an address publishes nowhere: this is the address a download button on
  // the site is already pointing at, so it is named, never guessed.
  if (!releases) {
    throw new Error(`Cannot address the releases repo. ${repoMissing('releases')}`);
  }

  const version = options.version || project.version;
  const target = options.target || targetNameFromDir(process.cwd()) || 'extension';
  const tag = `${target}-v${version}`;
  const run = (args) => gh([...args, '--repo', releases.slug], { execFn: options.execFn, env });
  const commit = env.GITHUB_SHA ? ` (built from ${env.GITHUB_SHA})` : '';

  logger.log(`Uploading packages to ${releases.slug} (${tag})...`);

  // `release view` exits non-zero on a tag with no release yet: that IS the
  // "create it" answer, and every other failure surfaces from the create below.
  try {
    run(['release', 'view', tag]);
  } catch (e) {
    run(['release', 'create', tag, '--title', `Extension v${version}`, '--notes', `Browser extension package for v${version}${commit}.`]);
  }

  const assets = [];
  for (const name of Object.keys(PATHS)) {
    const asset = path.join(process.cwd(), 'packaged', `extension-${name}.zip`);
    jetpack.copy(PATHS[name].zip, asset, { overwrite: true });
    run(['release', 'upload', tag, asset, '--clobber']);
    assets.push(asset);
  }

  logger.log(`Uploaded ${assets.length} package(s) to ${releases.slug} ${tag}`);

  return { repo: releases.slug, tag, assets };
}

/**
 * A store CLI's upload as a publish step: a stop lets it finish.
 * @param {string} command - The command line.
 * @param {{stop?: object, keys: object, env?: object}} options - The publish's hearStop, and the
 *   store's keys by the names the tool reads them under: its environment holds them over `env`
 *   (default: process.env), since any program on the machine can read a command line.
 * @param {function} onStart - Handed the child.
 * @returns {Promise<string>} Its stdout.
 * @throws {Error} Its stderr, when it exits non-zero.
 */
async function storeCli(command, { stop, keys, env = process.env }, onStart) {
  const { child, closed } = startProgram(command, [], { shell: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...env, ...keys }, finishes: true, stop });
  const printed = { stdout: '', stderr: '' };
  for (const name of ['stdout', 'stderr']) child[name].on('data', (chunk) => { printed[name] += chunk; });
  onStart(child);

  const { code } = await closed;
  if (code !== 0) throw new Error(printed.stderr || `Command failed with exit code ${code}`);
  return printed.stdout;
}

/**
 * Run a store CLI and, on failure, throw with its stdout ahead of its stderr:
 * chrome-webstore-upload-cli prints an error the store did not word to stdout,
 * and npx's warn line is then all its stderr holds. failureReason picks the line.
 * @param {string} command - The command line.
 * @param {object} keys - The store's keys, by the names the tool reads them under.
 * @param {object} options - The lane's: `env`, `executeFn` (tests) and `stop`.
 * @returns {Promise<string>} The command's stdout.
 * @throws {Error} The CLI's stdout and stderr, when it exits non-zero.
 */
async function runStoreCli(command, keys, { executeFn = storeCli, stop, env }) {
  let stdout = '';

  try {
    return await executeFn(command, { stop, keys, env }, (child) => {
      child.stdout.on('data', (chunk) => { stdout += chunk; });
    });
  } catch (e) {
    throw new Error([stdout.trim(), e.message].filter(Boolean).join('\n'));
  }
}

/**
 * Publish to the Chrome Web Store.
 *
 * The item id and the publisher ID are public and come from config
 * (`targets.<name>.listings.chrome`). The API credential is a secret, from `.env`.
 *
 * @param {object} [options]
 * @param {object} [options.config] - Resolved config (default: the consumer's).
 * @param {object} [options.env] - The environment holding the credential, and the tool's own (default: process.env).
 * @param {function} [options.executeFn] - Injectable shell exec (tests).
 * @returns {Promise<void>}
 */
async function publishToChrome(options) {
  options = options || {};

  // Get credentials from env
  const { env = process.env } = options;
  const clientId = env.CHROME_CLIENT_ID;
  const clientSecret = env.CHROME_CLIENT_SECRET;
  const refreshToken = env.CHROME_REFRESH_TOKEN;

  // Validate
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error('Missing Chrome credentials. Set CHROME_CLIENT_ID, CHROME_CLIENT_SECRET, CHROME_REFRESH_TOKEN in the .env of the brand or its company');
  }

  const { id, publisher } = requireListing(resolveConfig(options), 'chrome');

  chromeLogger.log('Uploading to Chrome Web Store...');

  // Use chrome-webstore-upload-cli with the chrome build
  const command = [
    `npx ${STORE_TOOLS.chrome}`,
    `--source "${PATHS.chrome.zip}"`,
    `--extension-id "${id}"`,
    `--publisher-id "${publisher}"`,
  ].join(' ');

  await runStoreCli(command, { CLIENT_ID: clientId, CLIENT_SECRET: clientSecret, REFRESH_TOKEN: refreshToken }, options);

  chromeLogger.log('Upload complete');
}

/**
 * The gecko id of the firefox artifact this publish signs.
 *
 * AMO uses the manifest's `browser_specific_settings.gecko.id` as the add-on's
 * GUID, so the id a first publish creates the listing under is known before it
 * runs. The package task puts the config's `listings.firefox.id` there when the brand
 * declares one and derives it from the brand facts otherwise, so this reads
 * the artifact rather than re-deriving anything.
 *
 * @returns {string} The id, or '' when the artifact declares none.
 */
function packagedGeckoId() {
  const manifest = jetpack.read(path.join(PATHS.firefox.raw, 'manifest.json'), 'json');

  return manifest?.browser_specific_settings?.gecko?.id || '';
}

/**
 * Publish to Firefox Add-ons (AMO). A FIRST publish (no `listings.firefox.id`)
 * creates the listing, which AMO refuses without a summary, a category and a
 * license, so only that one passes `--amo-metadata`. Never write the id back to
 * config here: on a runner the checkout is thrown away. The local scaffold pins
 * it (commands/lib/ensure-target.js).
 * @param {object} [options]
 * @param {object} [options.config] - Resolved config (default: the consumer's).
 * @param {object} [options.env] - See publishToChrome.
 * @param {function} [options.executeFn] - Injectable shell exec (tests).
 * @returns {Promise<void>}
 */
async function publishToFirefox(options) {
  options = options || {};

  const config = resolveConfig(options);

  // Get credentials from env
  const { env = process.env } = options;
  const apiKey = env.FIREFOX_API_KEY;
  const apiSecret = env.FIREFOX_API_SECRET;
  const channel = env.FIREFOX_CHANNEL || 'listed';

  // Validate
  if (!apiKey || !apiSecret) {
    throw new Error('Missing Firefox credentials. Set FIREFOX_API_KEY, FIREFOX_API_SECRET in the .env of the brand or its company');
  }

  // A declared listing id means the listing EXISTS: this is an update. The
  // artifact's gecko id is the same value when one is declared (the package
  // task writes it there), and on a first publish it is the guid AMO will
  // assign, so one id addresses both cases.
  const listed = listingId(config, 'firefox');
  const extensionId = listed || packagedGeckoId();

  if (!extensionId) {
    throw new Error(`Cannot address the Firefox listing: the packaged manifest carries no browser_specific_settings.gecko.id. Declare ${listingConfigPath(targetName(), 'firefox')} in config/omega.json5 and rebuild.`);
  }

  // The listing metadata, composed only where it is needed: the first publish.
  // The license is the target package.json's own `license` field, which every
  // OMEGA scaffold writes as UNLICENSED (AMO's `all-rights-reserved`).
  let metadataPath = '';

  // Log what we're doing
  if (listed) {
    firefoxLogger.log(`Updating existing add-on: ${extensionId}`);
  } else {
    firefoxLogger.log(`Creating new add-on as ${extensionId} (no ${listingConfigPath(targetName(), 'firefox')} in config)`);

    const metadata = amoMetadata({
      config,
      license: project.license,
      warn: (line) => firefoxLogger.warn(line),
    });

    metadataPath = path.join(process.cwd(), '.temp', 'amo-metadata.json');
    writeJson(metadataPath, metadata);

    firefoxLogger.log(`Listing metadata: categories ${metadata.categories.join(', ')}, license ${metadata.version.license}`);
  }

  // Use web-ext sign with firefox build
  // --approval-timeout=0 to skip waiting for approval (can take minutes to hours)
  // --artifacts-dir to prevent leaving web-ext-artifacts folder in project root
  const artifactsDir = path.join(process.cwd(), '.temp', 'web-ext-artifacts');
  const command = [
    `npx ${STORE_TOOLS.firefox} sign`,
    `--source-dir "${PATHS.firefox.raw}"`,
    `--artifacts-dir "${artifactsDir}"`,
    `--channel "${channel}"`,
    '--approval-timeout 0', // Don't wait for approval - it can take hours
    // web-ext's sign has no `--id` option; the packaged manifest's gecko id addresses the listing
    metadataPath ? `--amo-metadata "${metadataPath}"` : '',
  ].filter(Boolean).join(' ');

  // web-ext reads every option it was not given from `WEB_EXT_<OPTION>`
  await runStoreCli(command, { WEB_EXT_API_KEY: apiKey, WEB_EXT_API_SECRET: apiSecret }, options);

  // Clean up artifacts dir
  jetpack.remove(artifactsDir);

  firefoxLogger.log('Upload complete (approval may take time)');
}

/**
 * Publish to Microsoft Edge Add-ons.
 *
 * The product id comes from config (`targets.<name>.listings.edge.id`)
 * and the API credential from `.env`.
 *
 * @param {object} [options]
 * @param {object} [options.config] - Resolved config (default: the consumer's).
 * @param {object} [options.env] - The environment holding the credential (default: process.env).
 * @returns {Promise<void>}
 */
async function publishToEdge(options) {
  options = options || {};

  // Get credentials from env
  const { env = process.env } = options;
  const clientId = env.EDGE_CLIENT_ID;
  const apiKey = env.EDGE_API_KEY;

  // Validate
  if (!clientId || !apiKey) {
    throw new Error('Missing Edge credentials. Set EDGE_CLIENT_ID, EDGE_API_KEY in the .env of the brand or its company');
  }

  const { id: productId } = requireListing(resolveConfig(options), 'edge');

  // Helper for Edge API requests
  const edgeHeaders = {
    'Authorization': `ApiKey ${apiKey}`,
    'X-ClientID': clientId,
  };

  // Helper to parse Edge API response (handles empty bodies)
  async function parseEdgeResponse(response, label) {
    const text = await response.text();
    edgeLogger.log(`${label} - Status: ${response.status}, Body: ${text || '(empty)'}`);

    if (!text) {
      return { status: response.status, data: null };
    }

    try {
      return { status: response.status, data: JSON.parse(text) };
    } catch (e) {
      return { status: response.status, data: text };
    }
  }

  // Step 1: Upload the package first
  edgeLogger.log('Uploading to Microsoft Edge Add-ons...');

  const zipBuffer = jetpack.read(PATHS.chrome.zip, 'buffer');
  const uploadUrl = `https://api.addons.microsoftedge.microsoft.com/v1/products/${productId}/submissions/draft/package`;

  const uploadResponse = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      ...edgeHeaders,
      'Content-Type': 'application/zip',
    },
    body: zipBuffer,
  });

  const upload = await parseEdgeResponse(uploadResponse, 'Upload response');

  if (!uploadResponse.ok) {
    throw new Error(`Edge upload error: ${upload.status} - ${JSON.stringify(upload.data)}`);
  }

  edgeLogger.log('Package uploaded, submitting for review...');

  // Step 2: Submit for review - this is where we'll get InProgressSubmission if there's a pending review
  const publishUrl = `https://api.addons.microsoftedge.microsoft.com/v1/products/${productId}/submissions`;
  const publishResponse = await fetch(publishUrl, {
    method: 'POST',
    headers: {
      ...edgeHeaders,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      notes: `Automated publish of version ${project.version}`,
    }),
  });

  const publish = await parseEdgeResponse(publishResponse, 'Publish response');

  // Check for HTTP errors (4xx, 5xx)
  if (!publishResponse.ok) {
    // Check if it's a 409 Conflict or similar indicating in-progress submission
    if (publish.status === 409) {
      throw new Error('Extension already has a pending submission in review. Wait for it to complete before publishing again.');
    }
    throw new Error(`Edge publish error: ${publish.status} - ${JSON.stringify(publish.data)}`);
  }

  // Check for API-level failures (HTTP 200/202 but status: "Failed" in body)
  if (publish.data && typeof publish.data === 'object') {
    if (publish.data.status === 'Failed') {
      if (publish.data.errorCode === 'InProgressSubmission') {
        throw new Error('Extension already has a pending submission in review. Wait for it to complete before publishing again.');
      }
      if (publish.data.errorCode === 'UnpublishInProgress') {
        throw new Error('Extension is being unpublished. Wait for unpublish to complete before publishing.');
      }
      throw new Error(`Edge publish failed: ${publish.data.message || publish.data.errorCode || 'Unknown error'}`);
    }
  }

  // HTTP 202 Accepted means submission was queued successfully
  if (publish.status === 202) {
    edgeLogger.log('Submission accepted and queued for review');
  }

  edgeLogger.log('Upload complete');
}

// Export task
module.exports = series(publish);
module.exports.storeLanes = storeLanes;
module.exports.publishStores = publishStores;
module.exports.publishToGitHubRelease = publishToGitHubRelease;
module.exports.publishToChrome = publishToChrome;
module.exports.publishToFirefox = publishToFirefox;
module.exports.publishToEdge = publishToEdge;
