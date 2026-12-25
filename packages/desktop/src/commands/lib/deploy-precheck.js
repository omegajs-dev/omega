/**
 * deploy-precheck: desktop's STEPS for the network check `omega deploy` runs
 * before its dispatch; the runner is `@omega.js/devkit/deploy-precheck`.
 *
 * The two SIGNING steps (validate-certs, push-secrets) are fatal and everything
 * else is soft: missing or expired material stops the run here, instead of a
 * green run with an app Gatekeeper refuses. `--no-secrets` skips the whole
 * precheck, the same opt-out name on every target.
 */
const build = require('../../build.js');
const { runDeployPrecheck } = require('@omega.js/devkit/deploy-precheck');
const { releasesRepo, releasesOn, repoMissing } = require('@omega.js/config');
const { publishTargetSecrets } = require('@omega.js/devkit/target-secrets');
const { resolveToken, NO_TOKEN } = require('@omega.js/devkit/deploy');
const { updateManager } = require('./dependencies.js');

const package = build.getPackage('main');

/**
 * Create the brand's releases repo if missing, else bring its visibility and its
 * description up to date. The address is config-only, never the git remote: a brand
 * nested in another repo would provision under that repo's owner. PUBLIC, always: a
 * shipped app polls the feed with no token.
 *
 * @param {object} input
 * @param {Function} input.log - Progress line sink, `input.warn` the warning one.
 * @param {boolean} [input.dryRun] - Plan only, nothing is written.
 * @param {object} [input.env] - The environment `gh` runs in (default: process.env).
 */
async function provisionReleaseRepos({ log, warn, dryRun, env }) {
  const { ensureRepo } = require('@omega.js/devkit/github-repo');

  const config = build.getConfig({ env });
  if (!releasesOn(config)) return;

  const releases = releasesRepo(config);
  if (!releases) {
    warn(`provision-repos: could not address the releases repo. ${repoMissing('releases')}`);
    return;
  }

  const description = `Public release artifacts + auto-update feed for ${releases.owner}'s @omega.js/desktop apps. Managed by @omega.js/desktop.`;

  try {
    const result = await ensureRepo({
      owner: releases.owner,
      name: releases.name,
      private: false,
      description,
      autoInit: true,
    }, { dryRun, env });
    if (dryRun && result.planned.length) {
      log(`provision-repos: DRY RUN, planned: ${result.planned.join(', ')}`);
    } else if (result.changed) {
      log(`provision-repos: ✓ ${releases.slug} updated: ${result.planned.join(', ')}`);
    } else {
      log(`provision-repos: ✓ ${result.created ? 'created ' : ''}${releases.slug}${result.created ? '' : ' already exists'}: releases (auto-update feed + the site's download links)`);
    }
  } catch (e) {
    warn(`provision-repos: ✗ ${releases.slug} (releases): ${e.message}`);
  }
}

// The steps, in order
const STEPS = [
  {
    name: 'framework-freshness',
    run: ({ projectDir, log, warn, dryRun, env }) => updateManager({ projectDir, package, log, error: warn, dryRun, env }),
  },
  {
    // STRICT, and fatal: a deploy is how a signed release ships, so signing
    // material that is missing, expired or unreadable stops it here rather than
    // producing a green run with an unsigned app in it.
    name: 'validate-certs',
    fatal: true,
    run: async ({ env }) => {
      const validateCerts = require('../validate-certs.js');
      await validateCerts({ strict: true, env });
    },
  },
  {
    name: 'provision-repos',
    run: async ({ log, warn, dryRun, env }) => {
      // The same token chain the dispatch resolves (`GH_TOKEN` →
      // `GITHUB_TOKEN` → `gh auth token`): a machine signed in with `gh` and
      // no variable exported can provision its repos like any other.
      if (!resolveToken({ env })) {
        return log(`(Skipping repo provisioning. ${NO_TOKEN}.)`);
      }
      await provisionReleaseRepos({ log, warn, dryRun, env });
    },
  },
  {
    name: 'push-secrets',
    // No .env check and no PAT: the keys come from the composed target env and
    // the transport is `gh`'s own session. Fatal: the runner signs with what
    // this step sends, so a half publish must stop the deploy.
    fatal: true,
    run: ({ projectDir, log, warn, dryRun, env }) => publishTargetSecrets({
      targetDir: projectDir,
      target: 'desktop',
      logger: { log, warn, error: warn },
      dryRun,
      env,
    }),
  },
];

/**
 * @param {object} input
 * @param {string} input.projectDir - The target root.
 * @param {object} input.options - The parsed CLI options (`secrets: false` = opted out).
 * @param {object} input.logger - `{ log, warn, error }`.
 * @param {boolean} [input.dryRun] - Plan only; handed to every step.
 * @param {object} [input.env] - The environment every step runs in (default: process.env).
 * @returns {Promise<{ skipped: string }|{ ran: string[] }>} The steps that ran, or the opt-out marker.
 */
function deployPrecheck({ projectDir, options, logger, dryRun, env = process.env }) {
  return runDeployPrecheck({ projectDir, options, logger, steps: STEPS, dryRun, env });
}

module.exports = { deployPrecheck, provisionReleaseRepos };
