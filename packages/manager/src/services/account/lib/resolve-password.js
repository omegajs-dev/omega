/**
 * Per-account password resolution, strongest channel first:
 *
 *   1. env:  OMEGA_ACCOUNT_PASSWORD__SUPPORT_EXAMPLE_COM pins
 *            support@example.com, from the brand or the company .env.
 *   2. hook: config/hooks/account/password.js, in the brand or its company. A
 *            broken hook throws: an owner who wrote one never gets a fallback.
 *   3. seed: derived from ACCOUNT_PASSWORD_SEED, which is generated LAZILY, so a
 *            brand fully covered by the other two never grows one.
 */
const { randomBytes } = require('node:crypto');
const chalk = require('chalk').default;

const { loadHook, resolvedBrandHost } = require('@omega.js/config');
const { getApexDomain } = require('@omega.js/config/apex-domain');

const { writeEnvValue } = require('../../../lib/env-secret.js');
const { dryRunPlan } = require('../../../lib/run-gates.js');
const { derivePassword } = require('./password.js');

const HOOK_POINT = 'account/password';

// Firebase Auth's own minimum — catch a broken hook here, not as an opaque
// Identity Toolkit 400 later.
const MIN_PASSWORD_LENGTH = 6;

// Stands in for the host of a brand with no address. Another one changes the password of
// each product account made for such a brand.
const NO_HOST = 'invalid.test';

/**
 * The env var that pins a specific account's password.
 * @param {string} email - Resolved account email (templates already applied)
 * @returns {string} e.g. 'OMEGA_ACCOUNT_PASSWORD__SUPPORT_EXAMPLE_COM'
 */
function passwordEnvVar(email) {
  const key = email.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return `OMEGA_ACCOUNT_PASSWORD__${key}`;
}

/**
 * Build the per-account password resolver for one brand run.
 *
 * @param {Object} spec
 * @param {string} spec.brandRoot - Brand-monorepo root (hook + seed home)
 * @param {Object} spec.brand - brandConfig.brand (hook context: id, name, url); its host
 *   goes to the hook and into the seed derivation
 * @param {boolean} spec.dryRun - Dry runs never generate/persist a seed
 * @param {Object} [spec.env] - The env object the pins and the seed are read from, and a new seed lands in (default `process.env`)
 * @returns {(email: string) => Promise<{ password: string|null, source: string|null }>}
 *   password is null only in a dry run whose seed does not exist yet
 */
function createPasswordResolver({ brandRoot, brand, dryRun, env = process.env }) {
  const domain = resolvedBrandHost({ brand }) || NO_HOST;
  let hook; // undefined = not looked up yet; null = no hook file
  let seed; // undefined = not resolved yet; null = dry run without one

  return async function resolvePassword(email) {
    // 1. Explicit env pin
    const envVar = passwordEnvVar(email);
    if (env[envVar]) {
      return { password: env[envVar], source: `env ${envVar}` };
    }

    // 2. Owner hook (loaded once; a broken hook throws out of the service)
    if (hook === undefined) {
      hook = loadHook(brandRoot, HOOK_POINT, { env });
    }
    if (hook) {
      const password = await hook.fn({ email, domain, apex: getApexDomain(domain), brand });
      if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
        throw new Error(`Hook ${HOOK_POINT} (${hook.file}) returned an invalid password for ${email}: must be a string of at least ${MIN_PASSWORD_LENGTH} characters`);
      }
      return { password, source: `hook ${hook.file}` };
    }

    // 3. Seed derivation — the seed materializes on first need
    if (seed === undefined) {
      seed = env.ACCOUNT_PASSWORD_SEED || null;

      if (!seed && dryRun) {
        dryRunPlan('generate ACCOUNT_PASSWORD_SEED and save it to the brand .env');
      } else if (!seed) {
        seed = randomBytes(24).toString('base64url');
        const place = writeEnvValue({ brandRoot }, 'ACCOUNT_PASSWORD_SEED', seed);
        env.ACCOUNT_PASSWORD_SEED = seed;
        console.log(`      ${chalk.green('✓')} Generated ACCOUNT_PASSWORD_SEED and saved to ${place}`);
      }
    }

    return { password: seed ? derivePassword(seed, email, domain) : null, source: 'seed' };
  };
}

module.exports = { createPasswordResolver, passwordEnvVar };
