/**
 * The origin heal: after a transfer or a rename, a brand's `origin` is pointed at
 * the address GitHub answers with. GitHub's REDIRECT is the authority, not the
 * config. Anything it cannot answer (offline, no `gh` auth, a 404) is a silent
 * no-op: rewriting a remote on no answer would break a working checkout.
 *
 * DRIFT between that address and the repo the config derives is one printed line,
 * never fatal: a fatal boot would lock out the verbs that fix it. The prelude never
 * writes config: which of the two is wrong is a human's call. Only the WRITE fails
 * loudly: a `set-url` refused after `get-url` answered is a broken invariant.
 */

const { readOrigin, retargetRemoteUrl, setRemoteUrl } = require('../git-remote.js');
const github = require('../github-repo.js');

// The one network read runs on EVERY verb boot, so a network that hangs (a
// captive portal, a dropped link) is bounded here and lands on the same silent
// `unreachable` branch an offline machine does.
const GITHUB_READ_TIMEOUT_MS = 10000;

/**
 * @param {object} context - The prelude context.
 * @param {string|null} context.brandRoot - The brand root of the invocation.
 * @param {object} [context.config] - The composed omega config, when the caller has it.
 * @param {function} [context.execFn] - Injectable git exec (tests).
 * @param {function} [context.resolveRepo] - Injectable `(owner, name) => repo|null` (tests).
 * @param {function} [context.log] - Injectable line printer (tests).
 * @param {object} [context.env] - What git and `gh` run in and the config loads by (default: process.env).
 * @returns {{ healed: boolean, reason?: string, from?: string, to?: string, drift?: { origin: string, derived: string } }}
 */
function run(context = {}) {
  const { brandRoot, execFn, env = process.env } = context;
  const log = context.log || console.error;
  // Called through the module so the ONE network read has a seam a real CLI
  // boot can stub too (the integration test patches it here).
  const resolveRepo = context.resolveRepo || ((owner, name) => github.getRepo(owner, name, { timeout: GITHUB_READ_TIMEOUT_MS, env }));

  if (!brandRoot) return { healed: false, reason: 'no-brand' };

  // One stat before anything else (most boots in this monorepo's own trees and
  // in every fixture brand end there), then the remote itself.
  const current = readOrigin({ dir: brandRoot, execFn, env });
  if (!current.slug) return { healed: false, reason: current.reason };

  const { url, slug: from } = current;

  // The ONE network read, on the slug the checkout carries: GitHub follows its
  // own redirect and names where that repo lives now.
  let resolved;
  try {
    resolved = resolveRepo(current.owner, current.repo);
  } catch (e) {
    return { healed: false, reason: 'unreachable' };
  }
  if (!resolved) return { healed: false, reason: 'missing' };

  const to = resolved.full_name;
  let result;

  if (to.toLowerCase() === from.toLowerCase()) {
    result = { healed: false, reason: 'converged' };
  } else {
    setRemoteUrl({ dir: brandRoot, url: retargetRemoteUrl(url, to), execFn, env });
    log(`omega: origin healed from ${from} to ${to}`);
    result = { healed: true, from, to };
  }

  const config = composedConfig(brandRoot, { config: context.config, env });
  const { repoDrift, sourceRepo } = require('@omega.js/config');
  const drift = config ? repoDrift(to, config) : null;

  if (drift) {
    log(`omega: ${drift}`);
    result.drift = { origin: to, derived: sourceRepo(config).slug };
  }

  return result;
}

/**
 * The composed config the drift is read against: the caller's when it has one,
 * else loaded here, and an unloadable one answers null ("no drift"): a config
 * the boot cannot read is the VERB's failure to report, in its own words, never
 * a prelude's.
 *
 * @param {string} brandRoot - The brand root.
 * @param {object} options - `config`, the composed one when the caller has it, and `env`, what the load reads.
 * @returns {object|null}
 */
function composedConfig(brandRoot, { config, env }) {
  if (config) return config;

  const { loadConfig } = require('@omega.js/config');

  try {
    // The verb's own load writes the machine's brand list, and a dry run's writes nothing
    return loadConfig(brandRoot, undefined, { record: false, env }).config;
  } catch (e) {
    return null;
  }
}

module.exports = {
  name: 'origin-heal',
  verbs: 'all',
  run,
};
