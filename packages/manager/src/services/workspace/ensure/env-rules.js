/**
 * Say, at MANAGE time, which env keys the brand's OWN config made mandatory
 * and nobody has filled in: what a deploy would refuse over, the
 * earliest place a human hears about it. The answer is @omega.js/config's
 * missingEnvKeys for `deploy`, judged PER ENABLED TARGET against that target's
 * RESOLVED config (the services land their values in the target sections),
 * plus the keys no target reads (SENTRY_AUTH_TOKEN) judged against the brand
 * config and every target view. OMEGA's own keys are the env-keys op's, so
 * only what the config adds is named. It WARNS and never fails, judges the
 * resolved cascade in the run's env, names the BRAND-LEVEL key, and asks the
 * signing tree first for a desktop target and a backend, as the disperse service does.
 */
const path = require('node:path');
const chalk = require('chalk').default;

const { ENV_SCHEMA, missingConfigKeys, loadConfig, targetEntries, targetPath, TARGETS } = require('@omega.js/config');
const { derivePushKeys } = require('@omega.js/devkit/push-keys');
const { deriveSigningEnv } = require('@omega.js/devkit/signing-env');
const { DEFAULTS } = require('../../../config.js');

// The keys no target reads: a service's own, which no target-scoped pass
// could ever raise, so the brand-wide passes are kept to them
const TARGETLESS = new Set(ENV_SCHEMA.filter((entry) => entry.name && entry.targets.length === 0).map((entry) => entry.name));

/**
 * The env a target's rules are judged against. A desktop target's CSC_LINK and
 * APPLE_API_KEY and a backend's push keys come from the signing tree when nobody
 * typed them, so they are derived here too, or this op would call missing a key the
 * disperse service publishes. Over a COPY: every later service reads the run's env.
 *
 * @param {string} type - The target's framework type.
 * @param {string} targetDir - The target root, whose brand names the tree.
 * @param {object} options - `env`, the run's env, and `config`, the target's resolved one.
 * @returns {object} The env map to judge against.
 */
function envFor(type, targetDir, { env, config }) {
  if (!['desktop', 'backend'].includes(type)) {
    return env;
  }

  const values = { ...env };

  try {
    const { problems } = type === 'backend'
      ? derivePushKeys({ values, config, targetDir, environment: 'production', env })
      : deriveSigningEnv({ env, values, targetDir });
    for (const { key, reason } of problems) {
      console.log(`      ${chalk.yellow('⚠')} ${chalk.cyan(key)} cannot be used: ${reason}`);
    }
  } catch (error) {
    // A typed path that climbs out of its level is said here, and the walk goes on
    if (error.code !== 'LEVEL_PATH') throw error;
    console.log(`      ${chalk.yellow('⚠')} ${error.message}`);
  }

  return values;
}

module.exports = async (context) => {
  const { brandRoot, brandConfig, options = {} } = context;
  const { env: runEnv = process.env } = options;

  // Key presence in `targets` IS the enablement signal; a custom target
  // is a brand's own dir, not a framework the schema delivers keys to. The key
  // is the target's NAME and its `type` names the framework, so both
  // are read from the entry, never from the spelling of the key.
  const enabled = targetEntries(brandConfig).filter((entry) => TARGETS.includes(entry.type));

  const violations = [];
  const seen = new Set();
  const collect = (rows) => {
    for (const { key, path } of rows) {
      if (seen.has(key)) continue;
      seen.add(key);
      violations.push({ key, rule: 'requiredWhen', path });
    }
  };
  // What a deploy owes beyond what every brand owes: OMEGA's own keys are the
  // env-keys op's to name
  const configMade = (config, env, target) => missingConfigKeys(config, env, { target, verb: 'deploy' });
  const targetless = (rows) => rows.filter((row) => TARGETLESS.has(row.key));

  collect(targetless(configMade(brandConfig, runEnv)));

  for (const entry of enabled) {
    // The per-target view is @omega.js/config's resolution, not a merge of our
    // own: the same chain every framework's own load runs, from the target's dir.
    // Only a read, so no line in the machine's brand list (ensure/config.js).
    const targetDir = path.join(brandRoot, targetPath(brandConfig, entry.name));
    const { config } = loadConfig(targetDir, entry.type, { defaults: DEFAULTS, record: false, env: runEnv });
    const env = envFor(entry.type, targetDir, { env: runEnv, config });
    collect(configMade(config, env, entry.type));
    // ...and the service's own keys against that same view: the path that
    // requires one may be set on THIS surface only
    collect(targetless(configMade(config, env)));
  }

  if (violations.length === 0) {
    console.log(`      ${chalk.green('✓')} config-required env keys (all present)`);
    return { output: { envRules: { violations } } };
  }

  for (const { key, path } of violations) {
    console.log(`      ${chalk.yellow('⚠')} ${chalk.cyan(key)} is missing from the .env cascade: ${chalk.cyan(path)} in omega.json5 requires it`);
  }

  return { output: { envRules: { violations } } };
};
