/**
 * `omega deploy`: the explicit publish verb; a commit never publishes. It pushes
 * a snapshot of the brand folder to `omega-deploy`, the one branch CI builds, and
 * dispatches the scaffolded workflow (docs/shared/deploys.md § The verb).
 * Before that, the brand's .env keys are published as repo secrets
 * (`--no-secrets` opts out).
 *
 * --dry-run prints the dispatch and sends nothing; --local builds only.
 * --direct builds and pushes dist straight to the WEBSITE repo's gh-pages: the
 * lane the CI workflow itself runs, and the one for a brand with no workflows yet.
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const Logger = require('@omega.js/devkit/logger');
const { hearStop, stopError } = require('@omega.js/devkit/stop-signals');
const { startProgram, runProgram, assertEnded } = require('@omega.js/devkit/start-program');
const { deployViaDispatch, dispatchTarget, laneLabel, resolveToken } = require('@omega.js/devkit/deploy');
const attachLogFile = require('@omega.js/devkit/attach-log-file');
const { assertBrandVersion } = require('@omega.js/devkit/brand-version');
const { ensureTarget } = require('./lib/ensure-target.js');
const { deployPrecheck } = require('./lib/deploy-precheck.js');
const { resolvePathPrefix } = require('../path-prefix.js');

const logger = new Logger('deploy');

// The Pages custom domain is ONE derivation, shared with the manage walk that
// sets it on the repo ([#883](https://github.com/Omega-JS-Stack/omega/issues/883)):
// this lane writes the CNAME file the push publishes, and the two claiming
// different domains for one site is the bug that pairing them prevents.
const { pagesHost, pagesAddress, brandHost, repoMissing } = require('@omega.js/config');

/**
 * The URL this deploy PUBLISHES to, split where the host ends. Parsed by hand,
 * not through `new URL()`: the value may arrive without a scheme.
 * The top-level `url` answers first because it is THIS target's own url, so a
 * `targets/admin` deploy never publishes over the main site; `brand.url` is the
 * fallback for a brand running one web target.
 *
 * @param {object} config - Composed omega config (brand + local layers).
 * @returns {{ host: string, path: string }} '' each when no URL is known.
 */
function brandUrlParts(config) {
  const value = String(config.url || config.brand?.url || '').replace(/^https?:\/\//, '');
  const slash = value.indexOf('/');

  return slash === -1
    ? { host: value, path: '' }
    : { host: value.slice(0, slash), path: value.slice(slash) };
}

/**
 * WHICH target this lane runs in: its folder name inside a brand monorepo. A
 * standalone project's dir name is arbitrary, and `web` is the name its
 * scaffold declares.
 *
 * @param {string} cwd - The target dir.
 * @returns {string} The target name.
 */
function targetName(cwd) {
  const { targetNameFromDir } = require('@omega.js/config');

  return targetNameFromDir(cwd) || 'web';
}

/**
 * The WEBSITE repo this deploy publishes to: `<brand.id>-<target name>` under
 * the brand's owner, holding the BUILT site only, so a private source repo can
 * serve a public site. Read from config alone: GITHUB_REPOSITORY and `origin`
 * name the repo the checkout SITS IN, which is never the push target.
 *
 * @param {object} config - Composed omega config (brand + local layers).
 * @param {string} cwd - The target dir (its basename is the target name inside a brand).
 * @returns {{ owner: string, name: string, slug: string }|null} Null when the config names no owner (or no brand id), and null when another provider hosts this target.
 * @throws {Error} When the resolved target name is not declared in the config.
 */
function websiteAddress(config, cwd) {
  const { websiteRepo } = require('@omega.js/config');

  return websiteRepo(config, targetName(cwd));
}

/**
 * The base path this deploy publishes under, the `OMEGA_PATH_PREFIX` the build
 * mounts every root-relative URL under. An exported value WINS; a blank one is an
 * absence, because an unset Actions secret renders as an empty string. Otherwise
 * a domain serves at its root (a CNAME carries no path), a *.github.io url names
 * its own mount, and no url means the website repo's project address.
 *
 * @param {object} config - Composed omega config (brand + local layers).
 * @param {object} [options] - `env`, the environment to read (default: process.env), and `cwd`, the target dir, which names the target
 * @returns {string} '/' (domain root) or '/<name>/' (project address).
 */
function deployPathPrefix(config, { env = process.env, cwd = process.cwd() } = {}) {
  const explicit = String(env.OMEGA_PATH_PREFIX || '').trim();
  if (explicit) return explicit;

  if (pagesHost(config, targetName(cwd))) return '/';

  // A `*.github.io` brand.url names its own mount (#366): the path it carries
  // IS the base path, so the Pages address the loader fills an unset brand.url
  // with mounts where the website repo does. A bare Pages host names no
  // project and falls through to the slug.
  const fromBrandUrl = resolvePathPrefix(brandUrlParts(config).path);
  if (fromBrandUrl) return `${fromBrandUrl}/`;

  // ONE repo resolution with the direct plan: the address a plan publishes to
  // and the base path its build mounts under can never disagree.
  const website = websiteAddress(config, cwd);
  const prefix = website ? resolvePathPrefix(website.name) : '';

  return prefix ? `${prefix}/` : '/';
}

/**
 * A target's composed config, with validation findings treated as FATAL: the
 * deploy lanes' twin of the build's loadSiteData. Every finding names a key
 * nothing will read at runtime, so publishing from that config ships a site the
 * config does not describe. The build refuses the same file; these refuse it first.
 *
 * @param {string} dir - The consumer target dir.
 * @param {object} options - `env`, the environment the config loads under
 * @returns {object} The resolved config.
 * @throws {Error} When the config carries validation findings.
 */
function loadDeployConfig(dir, { env }) {
  const { loadConfig, formatErrors } = require('@omega.js/config');
  // Both lanes deploy a PRODUCTION site, so both read the production config:
  // the address, the CNAME and the base path this derives have to be the ones
  // the artifact is built with, never this machine's ambient overlay's.
  const { config, errors } = loadConfig(dir, 'web', { environment: 'production', env });

  if (errors && errors.length) {
    throw new Error(`config/omega.json5 is invalid:\n${formatErrors(errors)}`);
  }

  return config;
}


/**
 * `deployPathPrefix` for a target dir, loading that target's composed config:
 * the entry point for callers holding no config yet. The scaffolded CI
 * workflow runs exactly this (`@omega.js/web/deploy`) from the target dir, so
 * the dispatch lane and the direct lane derive through ONE function.
 *
 * @param {string} [dir] - The consumer target dir (defaults to cwd).
 * @param {object} [options]
 * @param {object} [options.env] - Environment to read (defaults to process.env).
 * @returns {string} '/' or '/<name>/'.
 */
function targetPathPrefix(dir = process.cwd(), { env } = {}) {
  return deployPathPrefix(loadDeployConfig(dir, { env }), { env, cwd: dir });
}

/**
 * The direct-deploy plan from the target's composed config: the website repo
 * (`websiteRepo`), the address it will serve at, and the base path its build
 * mounts under. TWO shapes, because GitHub Pages has two: a CUSTOM DOMAIN
 * publishes a CNAME and serves at its root, and a PROJECT site serves at
 * `https://<owner>.github.io/<name>/` with no CNAME.
 * @param {object} config - Composed omega config (brand + local layers).
 * @param {object} [options]
 * @param {object} [options.env] - Environment to read (defaults to process.env).
 * @param {string} [options.cwd] - Working tree to resolve the repo from (defaults to cwd).
 * @returns {{ owner: string, name: string, repo: string, pushUrl: string, branch: string, cname: string, url: string, pathPrefix: string }} `repo` is the `owner/name` slug; `cname` is '' for a project site.
 */
function buildDirectPlan(config, options) {
  const { env, cwd = process.cwd() } = options || {};
  const website = websiteAddress(config, cwd);

  if (!website) {
    throw new Error(`Direct deploy could not address the website repo. ${repoMissing('website')} A target whose hosting.provider is not github has no repo to push to.`);
  }

  const { owner, slug: repo } = website;
  const brandUrl = brandUrlParts(config);
  const cname = pagesHost(config, targetName(cwd));
  const pathPrefix = deployPathPrefix(config, { env, cwd });
  // A project site serves under the SAME base path the build mounts every URL
  // under, so the two can never drift apart (#358 derives both). Its host comes
  // from brand.url when that names the Pages address, else from the Pages
  // address the loader fills an unset brand.url with, never a second spelling.
  const projectHost = brandUrl.host || brandHost(pagesAddress(config, targetName(cwd)));
  const url = cname ? `https://${cname}` : `https://${projectHost}${pathPrefix}`;

  return {
    owner,
    name: website.name,
    repo,
    pushUrl: `https://github.com/${repo}.git`,
    branch: 'gh-pages',
    cname,
    url,
    pathPrefix,
  };
}

/**
 * Build, then push dist to the WEBSITE repo's gh-pages (CNAME + .nojekyll
 * included), then point Pages at that branch and domain. Both lanes run this
 * ONE path (the scaffolded workflow's deploy step calls the same verb), so the
 * first deploy of a fresh `<brand.id>-<name>` repo configures its own Pages
 * instead of waiting for the next manage walk.
 * @param {object} options - `dryRun`, and `env`, the environment of the whole deploy
 */
async function deployDirect({ dryRun, env }) {
  // Fatal BEFORE anything is planned, printed or pushed, a dry run included,
  // whose whole job is to say what a real run would do.
  const config = loadDeployConfig(process.cwd(), { env });

  const plan = buildDirectPlan(config, { env });
  const dist = path.join(process.cwd(), 'dist');

  if (dryRun) {
    logger.log('DRY RUN — direct deploy would:');
    logger.log(`  build, then push ${dist} → ${plan.pushUrl} (${plan.branch}), ${plan.cname ? `CNAME ${plan.cname}` : `project site ${plan.url} (no CNAME)`}`);
    return;
  }

  // Cached-only translation: a deploy must never hang on a live LLM pass, so cold
  // pages ship untranslated and `omega translate` fills the cache. This lane
  // builds LOCALLY, so it must hand `omega build` the mount point itself.
  logger.log('Building (production, cached-only translation)...');
  const buildEnv = { ...env, OMEGA_PATH_PREFIX: plan.pathPrefix };
  const stop = hearStop();
  // Config-derived values (pushUrl/branch/cname) pass as their own argv
  // elements: no shell parses them.
  const git = (...args) => execFileSync('git', args, { cwd: dist, stdio: ['ignore', 'pipe', 'inherit'], env });
  // Records key per target NAME: this target deploys itself, so a
  // targets/admin deploy lands under admin and targets/web stays web
  const { targetNameFromDir } = require('@omega.js/config');
  try {
    await runProgram('npm run build -- --cached-only', { env: buildEnv, stop });

    if (!fs.existsSync(path.join(dist, 'index.html')) && !fs.existsSync(path.join(dist, '404.html'))) {
      throw new Error(`Build produced no site in ${dist}: refusing to push an empty branch`);
    }

    logger.log(`Pushing dist → ${plan.repo}#${plan.branch} (${plan.cname ? `CNAME ${plan.cname}` : 'project site, no CNAME'})...`);
    // A project site has no custom domain to claim, and an empty CNAME file
    // would claim one: the step belongs to the domain shape only.
    if (plan.cname) {
      fs.writeFileSync(path.join(dist, 'CNAME'), plan.cname);
    }
    fs.writeFileSync(path.join(dist, '.nojekyll'), '');
    fs.rmSync(path.join(dist, '.git'), { recursive: true, force: true });

    git('init', '-q', '-b', plan.branch);
    git('add', '-A');
    git('-c', 'commit.gpgsign=false', 'commit', '-q', '-m', `Deploy ${plan.cname || plan.url} (omega deploy --direct)`);
    // A stop that came while the git steps above blocked comes ahead of the push
    await stop.throwIfAsked();
    const { stopped } = await pushDist(plan, { cwd: dist, stop, env });
    require('@omega.js/devkit/deploy-record').recordDeploy({ dir: process.cwd(), target: targetNameFromDir(process.cwd()) || 'web', detail: { method: 'direct' } });
    if (stopped !== null) throw stopError(stopped);
  } finally {
    fs.rmSync(path.join(dist, '.git'), { recursive: true, force: true });
    stop.unhear();
  }

  // Pages serves what was just pushed: idempotent, and a no-op on a repo
  // already serving that branch at that domain. The manage walk reconciles the
  // same two facts, so a machine without `gh` warns instead of failing a deploy
  // whose site is already published.
  try {
    require('@omega.js/devkit/github-repo').ensurePages({
      owner: plan.owner,
      name: plan.name,
      branch: plan.branch,
      cname: plan.cname || undefined,
    }, { logger, env });
  } catch (error) {
    logger.warn(`Could not configure Pages on ${plan.repo} (run \`omega manage\` to reconcile it): ${error.message}`);
  }

  logger.log(`Deployed — ${plan.url} serves once Pages picks up the push.`);
  return purgeAfterPublish(config, { env });
}

/**
 * Push the built branch to the website repo: the publish step, which a stop lets go on to its end.
 * The fresh repo in dist/ is authenticated for nothing, so the token reaches git through the config
 * ENV of this one process, and a failure is rethrown scrubbed, both from `@omega.js/devkit/git-auth`:
 * a credential in a push url is in git's own error output and in the machine's process list.
 * @param {object} plan - The direct-deploy plan (`pushUrl`, `branch`, `repo`).
 * @param {object} [options] - `cwd`, the dist repo to push from; `env`, read for the token and extended
 *   (process.env); `token` (the resolved one); `stop`, the deploy's hearStop; `execFn`, execFileSync's seam (tests).
 * @returns {Promise<{code: number, stopped: string|null}|*>} startProgram's end, or what the seam returns.
 * @throws {Error} When the push fails, with the token scrubbed out of the message; stopError's, untouched, for a stop.
 */
async function pushDist(plan, options) {
  const { resolveToken } = require('@omega.js/devkit/deploy');
  const { gitAuthEnv, scrubbedFailure } = require('@omega.js/devkit/git-auth');
  const opts = options || {};
  const push = async (file, args, spawnOptions) => {
    const end = await startProgram(file, args, { ...spawnOptions, finishes: true, stop: opts.stop }).closed;
    if (end.code !== 0) assertEnded(`Pushing to ${plan.repo}`, end);
    return end;
  };
  const execFn = opts.execFn || push;
  const env = opts.env || process.env;
  const token = opts.token === undefined ? resolveToken({ env }) : opts.token;

  try {
    return await execFn('git', ['push', '-q', '-f', plan.pushUrl, plan.branch], {
      cwd: opts.cwd,
      stdio: ['ignore', 'ignore', 'inherit'],
      env: { ...env, ...gitAuthEnv(token) },
    });
  } catch (error) {
    if (error.stopped) throw error;
    // Belt and braces: the token is in no argv here, but a future caller's
    // error text is never trusted with it.
    throw scrubbedFailure(`Pushing to ${plan.repo}`, error, token);
  }
}

/**
 * Post-publish Cloudflare purge (the content just changed, so clear the
 * zone's edge cache). Skips cleanly without a token; a purge FAILURE is a
 * warning, never a failed deploy: the site is already live.
 * @param {object} config - composed web config
 * @param {object} options - `env`, the environment holding the token
 */
async function purgeAfterPublish(config, { env }) {
  const { purgeZoneCache } = require('../purge.js');
  try {
    const result = await purgeZoneCache({ config, env });
    if (result.status === 'purged') {
      logger.log(`Cloudflare cache purged (zone ${result.zoneName || result.zone}).`);
    } else {
      logger.log(`Cloudflare purge skipped — ${result.reason}.`);
    }
  } catch (error) {
    logger.warn(`Cloudflare purge failed (site is live; run \`omega purge\` to retry): ${error.message}`);
  }
}

module.exports = async function (options) {
  options = options || {};
  // The one environment of the whole deploy, its steps and every program it starts
  const { env = process.env } = options;
  const dryRun = options.dryRun || options['dry-run'];

  // The whole verb goes to the target's own deploy log, from its first line
  // ([#873](https://github.com/Omega-JS-Stack/omega/issues/873)): the scaffold,
  // the precheck's refusals and the followed run all land in one file instead
  // of scrollback. Tees STACK, so a brand fan-out's log gets the same lines.
  attachLogFile(path.join(process.cwd(), 'logs', 'deploy.log'), { env });

  // The local half of the retired `omega setup` (#675) — idempotent, offline,
  // and quiet on a converged target. Runs before the manifest is read: it is
  // what writes that manifest on a virgin target.
  ensureTarget({ projectDir: process.cwd(), env, log: (line) => logger.log(line), warn: (line) => logger.warn(line) });

  // The brand's ONE version: a target that drifted from the brand root's is
  // refused here, before the precheck, so it never pushes its secrets or
  // dispatches a build of the wrong number. A read, so every lane reaches it.
  assertBrandVersion({ dir: process.cwd() });

  // Direct deploys build LOCALLY and push only the built output — local
  // file: packages are fine there (the monorepo model). The guard below
  // protects the CI-dispatch path, where CI rebuilds from pushed source.
  if (options.direct) {
    return deployDirect({ dryRun, env });
  }

  if (options.local) {
    logger.log('Building (local only — no dispatch)...');
    await runProgram('npm run build', { env });
    return;
  }

  // The workflow reads its secrets from the repo, so they are published here,
  // before the dispatch. A DRY RUN runs it too: every step is a read or a plan
  // under `dryRun`, so the preview is the real one.
  await deployPrecheck({ projectDir: process.cwd(), options, logger, dryRun, env });

  // ONE lane for all four targets (docs/shared/deploys.md). The address comes from
  // the brand's CONFIG, never a git remote: a remote names the repo the tree SITS
  // IN, which for a nested brand is the enclosing one. The workflow is the one
  // the target's scaffold composed at the brand root.
  const { owner, repo, workflow: WORKFLOW } = dispatchTarget({
    projectRoot: process.cwd(),
    config: loadDeployConfig(process.cwd(), { env }),
    workflow: 'build.yml',
  });
  // Read BEFORE the dispatch: it is what tells the follower which run is this
  // one rather than the run before it (#873).
  const since = new Date();
  const { plan, dispatched, lane, sha } = await deployViaDispatch({
    workflow: WORKFLOW,
    owner,
    repo,
    dir: process.cwd(),
    dryRun,
    // The brand root's one snapshot for the whole fan-out, when a brand-root
    // deploy spawned this verb (#901): the push is done, so this run
    // dispatches against that sha instead of pushing over it. Nobody types it.
    snapshot: options.snapshot,
    logger,
    env,
  });

  if (dispatched) {
    const { targetNameFromDir } = require('@omega.js/config');
    require('@omega.js/devkit/deploy-record').recordDeploy({ dir: process.cwd(), target: targetNameFromDir(process.cwd()) || 'web', detail: { method: 'dispatch' } });
    logger.log(`Dispatched ${WORKFLOW} (${laneLabel(lane, sha)}): CI builds and publishes this deploy.`);
    logger.log(`Watch: ${plan.runsUrl}`);

    // Follow the run to its verdict: a red run throws, so the verb's exit code is
    // the run's conclusion, not "the dispatch was accepted". The run must also be
    // building the tree this deploy pushed; a brand with no repo snapshots
    // nothing, so there is no sha and that check is off.
    await require('@omega.js/devkit/deploy-follow').followRun({
      owner,
      repo,
      workflow: WORKFLOW,
      since,
      headSha: sha,
      token: resolveToken({ env }),
      logger,
    });
  } else {
    logger.log(`DRY RUN (${laneLabel(lane)}), would send:`);
    logger.log(`  ${plan.method} ${plan.url}`);
    logger.log(`  body: ${JSON.stringify(plan.body)}`);
    logger.log(`  then watch: ${plan.runsUrl}`);
  }
};

module.exports.buildDirectPlan = buildDirectPlan;

module.exports.pushDist = pushDist;
module.exports.deployPathPrefix = deployPathPrefix;
module.exports.targetPathPrefix = targetPathPrefix;
