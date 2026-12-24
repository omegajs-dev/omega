/**
 * Ensure the brand .env carries every key OMEGA generates for itself, the env
 * schema's `generated` entries. A brand onboarded before a key existed gains it
 * here.
 *
 * Presence is judged on the RESOLVED value (the run's env, which manage layered
 * shell > brand .env > company .env), so a brand never shadows its company's value
 * with a fresh one. A value is never printed, only which key was minted.
 */
const chalk = require('chalk').default;

const { generatedEnvKeys } = require('@omega.js/config');
const { mintGeneratedKey, envHome } = require('../../../lib/env-secret.js');
const { dryRunPlan } = require('../../../lib/run-gates.js');

module.exports = async (context) => {
  const { options = {} } = context;
  const { env = process.env } = options;

  const minted = [];
  const planned = [];
  const present = [];

  for (const name of Object.keys(generatedEnvKeys())) {
    if (env[name]) {
      present.push(name);
      continue;
    }

    if (options.dryRun) {
      dryRunPlan(`mint ${name} into ${envHome(context, name).place}`);
      planned.push(name);
      continue;
    }

    // The mint — and its success line — live once, in lib/env-secret.js, so
    // this op and the setup contract report an identical key identically
    mintGeneratedKey(context, name, { env });
    minted.push(name);
  }

  if (present.length > 0) {
    console.log(`      ${chalk.green('✓')} generated keys (${present.length} present)`);
  }

  return { output: { envKeys: { minted, planned, present } } };
};
