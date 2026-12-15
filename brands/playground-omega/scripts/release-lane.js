// The playground's release lane, shared by both target deploy hooks: PRUNE the
// target's release family down to the newest one, so a deploy leaves exactly two
// releases live. The version comes from `omega bump`, never from this hook.
//
// Playground-only by construction: the releases repo is hard-coded and the brand
// guard runs FIRST, so a copy into another brand fails loudly instead of
// deleting that brand's releases.

const { execFileSync } = require('child_process');

const RELEASES_REPO = 'Omega-JS-Stack/playground-releases';
const BRAND_ID = 'playground';
const LOG_TAG = '[playground:hooks]';

/**
 * The default `gh` runner: stdout captured, stderr captured for the error.
 *
 * @param {string[]} args - The `gh` argv.
 * @returns {string} What `gh` printed.
 */
function defaultRun(args) {
  return execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/**
 * Prepare the playground for a deploy of ONE target: prune its release family.
 *
 * @param {object} ctx - The deploy hook ctx.
 * @param {object} ctx.build - The target's framework build module.
 * @param {object} options - The lane options.
 * @param {RegExp} options.tagFamily - Which release tags belong to this target (`/^v\d/`, `/^extension-v/`).
 * @param {Function} [options.run] - The `gh` runner (injected by tests).
 * @returns {Promise<void>}
 * @throws {Error} When the brand is not the playground.
 */
module.exports = async function prepareRelease({ build }, { tagFamily, run = defaultRun }) {
  const brandId = build.getConfig().brand.id;

  if (brandId !== BRAND_ID) {
    throw new Error(`scripts/release-lane.js belongs to the playground (brand.id "${BRAND_ID}") and refuses brand "${brandId}": it deletes releases on ${RELEASES_REPO}.`);
  }

  prune({ tagFamily, run });
};

/**
 * Delete every release of this target's family except the newest, so the deploy
 * that follows leaves two live.
 *
 * @param {object} options - The lane options.
 * @param {RegExp} options.tagFamily - Which release tags belong to this target.
 * @param {Function} options.run - The `gh` runner.
 * @returns {void}
 */
function prune({ tagFamily, run }) {
  const releases = JSON.parse(run(['release', 'list', '--repo', RELEASES_REPO, '--json', 'tagName,publishedAt', '--limit', '100']) || '[]');
  const family = releases
    .filter((release) => tagFamily.test(release.tagName))
    .sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt));

  if (family.length === 0) {
    return console.log(`${LOG_TAG} no ${tagFamily} release on ${RELEASES_REPO}, nothing to prune.`);
  }

  const [newest, ...stale] = family;

  for (const release of stale) {
    run(['release', 'delete', release.tagName, '--repo', RELEASES_REPO, '--cleanup-tag', '--yes']);
    console.log(`${LOG_TAG} deleted release ${release.tagName} and its tag on ${RELEASES_REPO}.`);
  }

  console.log(`${LOG_TAG} kept release ${newest.tagName} on ${RELEASES_REPO} (${stale.length} pruned).`);
}
