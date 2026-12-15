/**
 * Devlog backlinks: map every known brand repo to its public project (name +
 * URL), so the writer links each mentioned repo to its product. A repo not in
 * the map is linked to GitHub instead.
 *
 * A brand's repo is `@omega.js/config`'s `sourceRepo`, the derivation the repo
 * service reads too; a brand with no `repo.owner` is skipped.
 */

const { sourceRepo } = require('@omega.js/config');

/**
 * Resolve a loaded brand's repo identity, or null when it has none.
 *
 * @param {object} brand - Loaded brand (lib/brand.js loadBrand shape)
 * @returns {{ owner: string, repo: string }|null}
 */
function brandRepo(brand) {
  // The loaded brand's own id stands in for a config that names none: the
  // derivation needs both halves, and `<brand.id>-omega` is the whole name.
  const source = sourceRepo({ ...brand.config, brand: { ...brand.config.brand, id: brand.config.brand?.id || brand.id } });

  return source ? { owner: source.owner, repo: source.name } : null;
}

/**
 * Build the repo → project map across every loaded brand.
 *
 * @param {Array} brands - Loaded brands
 * @param {object} [params] - { excludeRepos }
 * @returns {Object<string, {project: string, url: string}>} repoName → project
 */
function buildProjectMap(brands, { excludeRepos = [] } = {}) {
  const map = {};

  for (const brand of brands) {
    const identity = brandRepo(brand);

    if (!identity || excludeRepos.includes(identity.repo)) {
      continue;
    }

    map[identity.repo] = {
      project: brand.config.brand?.name || brand.id,
      url: brand.config.brand?.url || '',
    };
  }

  return map;
}

/**
 * Build the complete brand repo list. The brand configs are the SSOT for
 * where every repo lives, so scanning is never limited to the hand-maintained
 * `orgs` list — that list only supplements this with non-brand repos
 * (frameworks, tooling).
 *
 * @param {Array} brands - Loaded brands
 * @param {object} [params] - { excludeRepos }
 * @returns {Array<{ owner: string, repo: string }>} Unique owner/repo pairs
 */
function buildBrandRepos(brands, { excludeRepos = [] } = {}) {
  const seen = new Set();
  const repos = [];

  for (const brand of brands) {
    const identity = brandRepo(brand);

    if (!identity || excludeRepos.includes(identity.repo)) {
      continue;
    }

    const key = `${identity.owner}/${identity.repo}`.toLowerCase();
    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    repos.push(identity);
  }

  return repos;
}

module.exports = { buildProjectMap, buildBrandRepos };
