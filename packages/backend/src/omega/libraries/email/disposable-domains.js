/**
 * The disposable-email-domain dataset: a committed SEED plus a gitignored refresh CACHE.
 * Source: https://github.com/disposable-email-domains/disposable-email-domains
 *
 * Only the deliberate `promote()` ever writes the seed: `refresh()` writes the cache
 * alone, so a suite run or a prepare build never dirties the git tree. With no
 * usable cache, the seed always answers.
 */
const path = require('path');
const jetpack = require('fs-jetpack');
const { writeJson } = require('@omega.js/devkit/write-json');
const { PACKAGE_ROOT } = require('../../../utils/package-root.js');

const SOURCE_URL = 'https://raw.githubusercontent.com/disposable-email-domains/disposable-email-domains/main/disposable_email_blocklist.conf';

// The committed baseline, beside the other email data files.
const SEED_PATH = path.join(__dirname, 'data', 'disposable-domains.json');

// The gitignored refresh cache, under the package root.
const CACHE_PATH = path.join(PACKAGE_ROOT, '.cache', 'email', 'disposable-domains.json');

/**
 * The active domain list: the refresh cache if usable, else the committed seed.
 *
 * @returns {string[]}
 */
function load() {
  try {
    const cached = jetpack.read(CACHE_PATH, 'json');
    if (Array.isArray(cached) && cached.length > 0) {
      return cached;
    }
  } catch (e) {
    // A truncated/corrupt cache (interrupted write) is an expected external
    // condition, not a bug — never fail an email lookup over it, use the seed.
  }

  // The seed list is large, so it loads only when the cache is missing or unreadable
  return require(SEED_PATH);
}

/**
 * Fetch the upstream list and write it to the gitignored cache. Never writes the seed.
 *
 * @returns {Promise<{ path: string, count: number }>}
 */
async function refresh() {
  const response = await fetch(SOURCE_URL);

  if (!response.ok) {
    throw new Error(`Failed to fetch: ${response.status} ${response.statusText}`);
  }

  const text = await response.text();
  const domains = text
    .trim()
    .split('\n')
    .map(d => d.trim().toLowerCase())
    .filter(Boolean);

  const unique = [...new Set(domains)].sort();

  writeJson(CACHE_PATH, unique);

  return { path: CACHE_PATH, count: unique.length };
}

/**
 * Advance the committed baseline: copy the refresh cache over the seed.
 * Deliberate only — nothing calls this automatically.
 *
 * @returns {{ path: string, count: number }}
 */
function promote() {
  const cached = jetpack.read(CACHE_PATH, 'json');

  if (!Array.isArray(cached) || cached.length === 0) {
    throw new Error(`No usable refresh cache at ${CACHE_PATH} — run \`node scripts/update-disposable-domains.js\` first.`);
  }

  writeJson(SEED_PATH, cached);

  return { path: SEED_PATH, count: cached.length };
}

module.exports = { SOURCE_URL, SEED_PATH, CACHE_PATH, load, refresh, promote };
