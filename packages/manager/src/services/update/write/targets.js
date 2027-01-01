/**
 * Install + build every target-mapped dir.
 *
 * ONE `npm install` at the brand root, skipped when every target's declared deps
 * already resolve, so a brand nested inside a larger workspace never grows a stray
 * node_modules. Builds are INCREMENTAL: a target unchanged since its last good
 * build skips (lib/fingerprint.js), and `--force` ignores the cache.
 *
 * RunSummary's drill-down reads the output shape: { results: { [target]: {
 * steps: [{ phase, success, error?, skipped? }] } } }.
 */
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const chalk = require('chalk').default;
const jetpack = require('fs-jetpack');

const { envLayerFiles, ENV_ENVIRONMENTS, targetType, BRANDMARK_SOURCE } = require('@omega.js/config');
const { resolvePackageDir } = require('@omega.js/devkit/local');
const { ENV_FILE } = require('@omega.js/devkit/env-file');
const { stopError } = require('@omega.js/devkit/stop-signals');

const { runCommand } = require('../../../lib/run-command.js');
const { npmInstall } = require('../../../lib/npm-install.js');
const { dryRunPlan } = require('../../../lib/run-gates.js');
const { targetEnv } = require('../../../lib/target-env.js');
const { fingerprintTarget } = require('../lib/fingerprint.js');
const { readCache, writeCache, CACHE_VERSION } = require('../lib/cache.js');

/**
 * One env LAYER's files: the base `.env` plus its `.env.<environment>` overlays.
 * EVERY environment is fingerprinted, since a build can run under any of them and
 * an overlay edit must dirty the target like a base-file edit.
 *
 * @param {string} label - The layer's fingerprint label ('brand-env').
 * @param {string} root - The dir whose `.env` is this layer.
 * @returns {Array<{ label: string, file: string }>} One entry per layer file.
 */
function envLayerEntries(label, root) {
  const base = path.join(root, ENV_FILE);
  const files = [...new Set(ENV_ENVIRONMENTS.flatMap((environment) => envLayerFiles(base, environment)))];

  return files.map((file) => ({
    label: file === base ? label : `${label}.${file.slice(base.length + 1)}`,
    file,
  }));
}

/**
 * What a target's build reads off one level above it: the config, the .env files,
 * the shared website themes and the brandmark its images are made from.
 *
 * @param {string} label - The level's fingerprint label ('brand').
 * @param {string} root - The level's root.
 * @returns {Array<{ label: string, file: string }>} One entry per path, held or not.
 */
function levelEntries(label, root) {
  return [
    { label: `${label}-config`, file: path.join(root, 'config', 'omega.json5') },
    ...envLayerEntries(`${label}-env`, root),
    { label: `${label}-themes`, file: path.join(root, 'themes') },
    { label: `${label}-brandmark`, file: path.join(root, BRANDMARK_SOURCE) },
  ];
}

/**
 * The files OUTSIDE the target tree that its build still reads: the brand's, and
 * its company's when there is a company tree, with the backend code that one shares.
 * An edit to one must dirty every target's fingerprint, or the converged skip serves
 * stale output.
 */
function chainFiles({ brandRoot, companyRoot }) {
  return [
    ...levelEntries('brand', brandRoot),
    ...(companyRoot ? [
      ...levelEntries('company', companyRoot),
      { label: 'company-targets', file: path.join(companyRoot, 'targets') },
    ] : []),
  ];
}

/**
 * Collect declared deps (dependencies + devDependencies) missing from an
 * target's resolution climb.
 */
function missingDeps(targetPath) {
  const pkg = jetpack.read(path.join(targetPath, 'package.json'), 'json');
  if (!pkg) return [];

  const declared = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
  return declared.filter((name) => !resolvePackageDir(name, targetPath));
}

module.exports = async ({ brandRoot, companyRoot, targets, options }) => {
  const { env = process.env, shell } = options;
  const mappedTargets = targets.filter((entry) => entry.target);
  const results = {};
  let failed = false;

  // ─── Install phase (once, at the brand root) ──────────────────────────────
  const missing = mappedTargets.flatMap((entry) => missingDeps(entry.path).map((dep) => `${entry.name}:${dep}`));
  const installSteps = [];

  if (missing.length === 0) {
    console.log(`      ${chalk.dim('⊘ install: all dependencies resolve')}`);
    installSteps.push({ phase: 'install', success: true, skipped: true });
  } else if (options.dryRun) {
    dryRunPlan(`install the brand's dependencies (missing: ${missing.join(', ')})`);
    installSteps.push({ phase: 'install', success: true, skipped: true, dryRun: true });
  } else {
    console.log(`      ${chalk.dim('→')} Installing dependencies ${chalk.dim(`(missing: ${missing.join(', ')})`)}`);
    const result = await npmInstall(brandRoot, undefined, { env });
    installSteps.push({ phase: 'install', ...result });
    if (!result.success) {
      failed = true;
      // Local-first era: the frameworks aren't on the registry yet
      if (missing.some((entry) => entry.includes('@omega.js/'))) {
        console.log(`      ${chalk.yellow('⚠')} @omega.js/* packages are not published yet: link the brand with ${chalk.bold('omega i local')} at the brand root (or a workspace/file: reference).`);
      }
    }
  }

  results.root = { steps: installSteps };

  // ─── Build phase (per target, incremental) ────────────────────────────────
  const cache = readCache(brandRoot);
  const chain = chainFiles({ brandRoot, companyRoot });
  const nextTargets = {};

  for (const entry of mappedTargets) {
    const steps = [];
    const cached = cache.targets[entry.name];

    if (failed) {
      // Nothing was rebuilt, so last run's verdict for this target still stands
      if (cached) nextTargets[entry.name] = cached;
      steps.push({ phase: 'build', success: true, skipped: true, reason: 'install failed' });
      results[entry.name] = { steps };
      continue;
    }

    const pkg = jetpack.read(path.join(entry.path, 'package.json'), 'json');
    // Only worth sweeping when there's a cached verdict to compare against
    // and the run is allowed to honour it
    const fingerprint = cached && pkg?.scripts?.build && !options.force
      ? fingerprintTarget(entry.path, chain)
      : null;
    const converged = Boolean(fingerprint)
      && cached.files === fingerprint.files
      && cached.frameworks === fingerprint.frameworks;

    if (!pkg?.scripts?.build) {
      console.log(`      ${chalk.dim(`⊘ ${entry.name}: no build script`)}`);
      steps.push({ phase: 'build', success: true, skipped: true, reason: 'no build script' });
    } else if (converged) {
      console.log(`      ${chalk.dim(`⊘ ${entry.name}: converged (target files + @omega.js/* unchanged)`)}`);
      nextTargets[entry.name] = cached;
      steps.push({ phase: 'build', success: true, skipped: true, reason: 'converged' });
    } else if (options.dryRun) {
      dryRunPlan(`run npm run build in ${entry.name}`);
      steps.push({ phase: 'build', success: true, skipped: true, dryRun: true });
    } else {
      // Non-interactive runs (pipeline, CI, `omega dev`'s boot manage cycle)
      // must be deterministic: every build that translates reads the committed
      // cache only, never a live provider call mid-run (the law deploys follow).
      // New strings translate on the next interactive run.
      const buildArgs = ['run', 'build'];
      if (targetType(entry.target)?.translates && env.OMEGA_NON_INTERACTIVE === '1') {
        buildArgs.push('--', '--cached-only');
      }
      console.log(`      ${chalk.dim('→')} ${entry.name}: npm ${buildArgs.join(' ')}`);
      const result = await runCommand('npm', buildArgs, entry.path, undefined, { env: targetEnv(entry, 'build', { shell }) });
      // The walk ends here, and the command with it: no later target builds
      if (result.stopped) throw stopError(result.stopped);
      steps.push({ phase: 'build', ...result });

      if (result.success) {
        // Re-fingerprint AFTER the build: a build that writes back into its
        // own sources (the web translation cache) would otherwise leave the
        // target looking fresh forever. A failed build records nothing, so the
        // next run retries it.
        nextTargets[entry.name] = { ...fingerprintTarget(entry.path, chain), updatedAt: new Date().toISOString() };
      } else {
        failed = true;
      }
    }

    results[entry.name] = { steps };
  }

  // One write, only when something moved (a build landed, a target left the
  // brand, or the file was missing/unreadable and this rebuilds it). Keys are
  // sorted so a converged rerun produces the byte-identical file it read.
  const nextCache = {
    version: CACHE_VERSION,
    targets: Object.fromEntries(Object.keys(nextTargets).sort().map((name) => [name, nextTargets[name]])),
  };

  if (!options.dryRun && !isDeepStrictEqual(nextCache, cache)) {
    writeCache(brandRoot, nextCache);
  }

  return {
    status: failed ? 'error' : 'success',
    output: { results },
  };
};
