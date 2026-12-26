/**
 * Ensure a web target that translates with the `claude` provider declares and
 * installs the Claude translation SDK. `@omega.js/web` leaves it to the consumer,
 * as an OPTIONAL PEER, because it is heavy and translation is opt-in; the extension
 * declares it itself.
 *
 * A spec the consumer already chose is never overwritten, and turning translation
 * off never REMOVES the dep: uninstalling on a config flip is riskier.
 */
const path = require('node:path');
const chalk = require('chalk').default;
const jetpack = require('fs-jetpack');

const { loadConfig } = require('@omega.js/config');
const { resolveTranslationSettings } = require('@omega.js/devkit/translate');
const { resolvePackageRealDir } = require('@omega.js/devkit/local');
const { npmInstall } = require('../../../lib/npm-install.js');
const { dryRunPlan } = require('../../../lib/run-gates.js');
const { writeJson } = require('@omega.js/devkit/write-json');

const SDK = '@anthropic-ai/claude-agent-sdk';

// Bootstrap range for a brand whose @omega.js/web isn't installed yet (a fresh
// clone's first manage). The authoritative copy is web's own optional peer
// (packages/web/package.json `peerDependencies`), read off the INSTALLED web
// package whenever it resolves, so the range always matches that version.
const FALLBACK_RANGE = '>=0.2';

/**
 * The SDK range `@omega.js/web` declares as its optional peer, read from the
 * target's installed copy via devkit's one node_modules walk
 * (`resolvePackageRealDir`).
 *
 * @param {string} targetPath - Absolute target root
 * @returns {string} The declared peer range, or FALLBACK_RANGE when web isn't installed
 */
function sdkRange(targetPath) {
  const web = resolvePackageRealDir('@omega.js/web', targetPath);
  if (!web) return FALLBACK_RANGE;

  return jetpack.read(path.join(web, 'package.json'), 'json').peerDependencies?.[SDK] || FALLBACK_RANGE;
}

/**
 * Does this target's resolved config ask for the claude translation provider?
 * devkit's resolver is the SSOT for the section's defaults (absent `enabled`
 * is on, an absent `providers` block is claude, no languages is off).
 *
 * @param {object} entry - Discovered target dir ({ path, target, ... })
 * @param {object} options - `env`, the run's env, which the load reads
 * @returns {boolean}
 */
function wantsClaudeTranslation(entry, { env }) {
  // Only a read, so no line in the machine's brand list (ensure/config.js)
  const { config } = loadConfig(entry.path, entry.target, { record: false, env });
  const settings = resolveTranslationSettings(config);

  return settings.enabled && settings.provider === 'claude';
}

module.exports = async ({ brandRoot, targets, options = {}, runCommand }) => {
  const drifted = [];
  const findings = [];

  for (const entry of targets.filter((item) => item.target === 'web')) {
    let wanted;
    try {
      wanted = wantsClaudeTranslation(entry, { env: options.env });
    } catch (error) {
      // An unreadable translation section (an unknown language code, say) is an
      // TARGET-level finding, so it warns and leaves that target alone rather than
      // halting the whole manage walk (the sibling convention stated in
      // ensure/config.js). The web target's own translate run is the hard gate.
      const finding = `${entry.name}: ${error.message}`;
      console.log(`      ${chalk.yellow('⚠')} ${finding}`);
      findings.push(finding);
      continue;
    }

    if (!wanted) continue;

    const pkgPath = path.join(entry.path, 'package.json');
    const pkg = jetpack.read(pkgPath, 'json');
    if (!pkg) {
      console.log(`      ${chalk.dim(`⊘ ${entry.name}: no package.json yet`)}`);
      continue;
    }

    if (pkg.dependencies?.[SDK] || pkg.devDependencies?.[SDK]) continue;

    drifted.push({ entry, pkgPath, pkg, range: sdkRange(entry.path) });
  }

  // Any finding warns the operation, whatever the drift work on the readable
  // targets returned
  const withFindings = (result) => (findings.length === 0
    ? result
    : { ...result, status: 'warned', reason: result?.reason || findings.join('; '), output: { ...result?.output, findings } });

  if (drifted.length === 0) {
    if (findings.length === 0) console.log(`      ${chalk.green('✓')} Translation SDK converged`);
    return withFindings(null);
  }

  const summary = drifted.map(({ entry, range }) => `${entry.name}: ${SDK}@${range}`).join(', ');

  if (options.dryRun) {
    return withFindings(dryRunPlan(
      `add the translation SDK (${summary}) and install it`,
      { output: { translationSdk: 'planned' } },
    ));
  }

  for (const { entry, pkgPath, pkg, range } of drifted) {
    pkg.dependencies = { ...pkg.dependencies, [SDK]: range };
    writeJson(pkgPath, pkg);
    console.log(`      ${chalk.green('✓')} ${entry.name}: added ${SDK}@${range} (translation.providers.claude)`);
  }

  // One install at the brand root, since npm workspaces cover every target (the
  // same shape the update service's install phase uses)
  console.log(`      ${chalk.dim('→')} Installing dependencies ${chalk.dim(`(${SDK})`)}`);
  const result = await npmInstall(brandRoot, runCommand, { env: options.env });

  const added = drifted.map(({ entry }) => entry.name);

  if (!result.success) {
    console.log(`      ${chalk.yellow('⚠')} The install failed (${result.error}); the dep is declared, so install it by hand`);
    return withFindings({ status: 'warned', reason: 'the install failed: install the SDK by hand', output: { translationSdk: { added, installed: false, error: result.error } } });
  }

  return withFindings({ output: { translationSdk: { added, installed: true } } });
};

// Exported for the drift-pin test: the bootstrap range must track web's peer
module.exports.FALLBACK_RANGE = FALLBACK_RANGE;
