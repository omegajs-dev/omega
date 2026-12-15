/**
 * Self-host Firebase's OAuth helper files into the built site, fetched from
 * {projectId}.firebaseapp.com at production build time. That lets authDomain be
 * the BRAND host on static hosting, so the sign-in redirect stays first-party and
 * survives browser storage partitioning.
 *
 * The fetch writes through to the brand's cache, keyed by project id because
 * init.json is project-specific. A failure serves the last good copy with a loud
 * warn; with NOTHING cached it is fatal, because a site without the handler
 * silently breaks sign-in.
 */
const crypto = require('node:crypto');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { isDemoProject } = require('@omega.js/config');
const { writeJson } = require('@omega.js/devkit/write-json');

// The two PAGE files land as .html, never extensionless: GitHub Pages serves a
// literal extensionless file as a download, and its clean-URL fallback to
// handler.html applies only when no such file exists. The iframe page's ?cb= is a
// HASH of iframe.js, which the scaffolded edge cache rule pins for a year.
const HELPER_FILES = [
  { remote: '__/auth/handler', local: '__/auth/handler.html' },
  { remote: '__/auth/handler.js' },
  { remote: '__/auth/experiments.js' },
  { remote: '__/auth/iframe', local: '__/auth/iframe.html' },
  { remote: '__/auth/iframe.js' },
  { remote: '__/firebase/init.json' },
];

// The cache's own file: the six helpers land under the cache root at their
// remote paths, and this stamps WHEN they were fetched (the staleness the
// fallback warn names).
const CACHE_META = 'fetched.json';

const IFRAME_PAGE = '__/auth/iframe';
const IFRAME_SCRIPT = '__/auth/iframe.js';
const IFRAME_SRC_MARKER = 'src="iframe.js"';

const TRIES = 3;

/**
 * Fetch one helper file with retries.
 * @param {string} url
 * @returns {Promise<string>}
 */
async function fetchText(url) {
  let lastError;
  for (let attempt = 1; attempt <= TRIES; attempt++) {
    try {
      const response = await fetch(url);
      if (!response.ok) {
        const error = new Error(`HTTP ${response.status}`);
        // A 4xx from the static helper host is not transient (wrong project
        // id, helper path gone) — fail fast; retry only network errors + 5xx.
        error.permanent = response.status >= 400 && response.status < 500;
        throw error;
      }
      return await response.text();
    } catch (error) {
      lastError = error;
      if (error.permanent) {
        break;
      }
    }
  }
  throw new Error(`Failed to fetch Firebase auth helper ${url}: ${lastError.message}`);
}

/**
 * Read a complete cached helper set. A PARTIAL cache is no cache — a build
 * shipped from half a helper set breaks sign-in the same way an empty one
 * does, so the miss falls through to the fetch error.
 * @param {string} cacheRoot - per-project cache dir
 * @returns {{ contents: Map<string, string>, fetchedAt: string }|null}
 */
function readCache(cacheRoot) {
  const meta = jetpack.read(path.join(cacheRoot, CACHE_META), 'json');
  if (!meta || !meta.fetchedAt) {
    return null;
  }

  const contents = new Map();
  for (const file of HELPER_FILES) {
    const content = jetpack.read(path.join(cacheRoot, file.remote));
    if (content === undefined) {
      return null;
    }
    contents.set(file.remote, content);
  }

  return { contents, fetchedAt: meta.fetchedAt };
}

/**
 * Write the freshly fetched helper set through to the cache (the RAW fetched
 * bytes — the iframe rewrite is derived from them on every build, so a cached
 * build emits the same file the fetched one did).
 * @param {string} cacheRoot - per-project cache dir
 * @param {Map<string, string>} contents - remote path → content
 */
function writeCache(cacheRoot, contents) {
  for (const file of HELPER_FILES) {
    jetpack.write(path.join(cacheRoot, file.remote), contents.get(file.remote));
  }
  writeJson(path.join(cacheRoot, CACHE_META), { fetchedAt: new Date().toISOString() });
}

/**
 * Fetch the Firebase auth helper files into the built site.
 * @param {object} options
 * @param {object} options.siteData - resolved omega config shape (reads cloud.config.projectId)
 * @param {string} options.outDir - built-site output dir
 * @param {object} options.logger - devkit logger
 * @param {string} [options.baseUrl] - source origin override (tests serve the fixture files locally)
 * @param {string} [options.cacheDir] - persistent cache root (the brand's .omega/cache/firebase-auth)
 * @param {object} [options.env] - the environment holding the OMEGA_SKIP_FIREBASE_AUTH switch (default: process.env)
 * @returns {Promise<{ skipped: string|false, cached?: boolean }>}
 */
async function fetchFirebaseAuthHelpers(options) {
  const { siteData, outDir, logger, env = process.env } = options;
  const projectId = siteData.cloud && siteData.cloud.config && siteData.cloud.config.projectId;

  if (env.OMEGA_SKIP_FIREBASE_AUTH === 'true') {
    logger.warn('firebase-auth: skipped via OMEGA_SKIP_FIREBASE_AUTH — sign-in redirects will 404 on this build');
    return { skipped: 'env' };
  }
  if (!projectId) {
    logger.log('firebase-auth: no cloud.config.projectId — helper files skipped');
    return { skipped: 'no-project' };
  }
  if (isDemoProject(projectId)) {
    logger.log(`firebase-auth: offline project ${projectId} — helper files skipped`);
    return { skipped: 'demo-project' };
  }

  const base = options.baseUrl || `https://${projectId}.firebaseapp.com`;
  // init.json is project-specific, so one cache per project id
  const cacheRoot = options.cacheDir ? path.join(options.cacheDir, projectId) : null;

  // Fetch everything first — the iframe rewrite needs iframe.js' content
  let contents;
  let cached = false;
  try {
    contents = new Map(await Promise.all(HELPER_FILES.map(async (file) => {
      const content = await fetchText(`${base}/${file.remote}`);
      return [file.remote, content];
    })));
    if (cacheRoot) {
      writeCache(cacheRoot, contents);
    }
  } catch (error) {
    // Nothing cached = nothing to serve: a site without the handler breaks
    // sign-in silently, so the build still fails loudly.
    const fallback = cacheRoot && readCache(cacheRoot);
    if (!fallback) {
      throw error;
    }

    const age = Math.floor((Date.now() - Date.parse(fallback.fetchedAt)) / 86400000);
    logger.warn(`firebase-auth: fetch from ${base} failed (${error.message}) — serving the CACHED helper files fetched ${fallback.fetchedAt} (${age} day(s) old); rerun online to refresh them`);
    contents = fallback.contents;
    cached = true;
  }

  const scriptHash = crypto.createHash('md5').update(contents.get(IFRAME_SCRIPT)).digest('hex').slice(0, 8);
  const iframePage = contents.get(IFRAME_PAGE);
  if (iframePage.includes(IFRAME_SRC_MARKER)) {
    contents.set(IFRAME_PAGE, iframePage.replace(IFRAME_SRC_MARKER, `src="iframe.js?cb=${scriptHash}"`));
  } else {
    // Firebase changed the iframe markup — the year-long edge cache on
    // iframe.js can now serve a stale script against a new handler.
    logger.warn(`firebase-auth: ${IFRAME_SRC_MARKER} not found in ${IFRAME_PAGE} — cache breaker NOT applied; check Firebase's helper markup`);
  }

  for (const file of HELPER_FILES) {
    jetpack.write(path.join(outDir, file.local || file.remote), contents.get(file.remote));
  }

  logger.log(`firebase-auth: self-hosted ${HELPER_FILES.length} helper files from ${cached ? 'the local cache' : `${projectId}.firebaseapp.com`} → /__/`);
  return { skipped: false, cached };
}

module.exports = { fetchFirebaseAuthHelpers, HELPER_FILES };
