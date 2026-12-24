/**
 * The one writer of a key: persist it in the `.env` it belongs in, the brand's or
 * its company's (answer-home.js), so every future run (and CI) sees the same value.
 *
 * mintGeneratedKey is the ONE mint for the env schema's `generated:` keys: the
 * workspace env-keys op and the setup contract (lib/service-input.js) both call
 * it, so a brand cannot tell which one got there first. requireGeneratedKey is
 * the ONE check an operation reads such a key through.
 */
const { join } = require('node:path');
const chalk = require('chalk').default;
const jetpack = require('fs-jetpack');

const { generatedEnvKeys, envSchemaEntry, envFileValues, assertEnvReadsBack, envLine } = require('@omega.js/config');
const { setEnvLines } = require('@omega.js/devkit/env-lines');
const { ENV_FILE } = require('@omega.js/devkit/env-file');
const { answerHome, isShared } = require('./answer-home.js');
const { convergeEnv } = require('./env-order.js');

/** One folder's `.env` as written, empty with none. */
const readEnv = (root) => jetpack.read(join(root, ENV_FILE)) || '';

/**
 * The home of one key: answerHome, with a shared key the brand's own `.env` holds a
 * value for kept in the brand, since that line would win over the company's.
 *
 * @param {object} context - The run's folders ({ brandRoot, companyRoot })
 * @param {string} name - Env var name
 * @returns {{ root: string, place: string }}
 */
function envHome(context, name) {
  const home = answerHome(context, envSchemaEntry(name), ENV_FILE);
  const inBrand = isShared(context, home) && envFileValues(readEnv(context.brandRoot))[name] !== undefined;

  return inBrand ? answerHome(context, undefined, ENV_FILE) : home;
}

/**
 * What a run that asks nobody says of the keys it misses: each name with the file it
 * is added to by hand, the names of one file together.
 *
 * @param {object} context - The run's folders ({ brandRoot, companyRoot })
 * @param {string[]} names - Env var names
 * @returns {string} e.g. `STRIPE_SECRET_KEY: add to the brand .env`
 */
function addByHand(context, names) {
  const byPlace = Object.groupBy(names, (name) => envHome(context, name).place);

  return Object.entries(byPlace).map(([place, keys]) => `${keys.join(', ')}: add to ${place}`).join('; ');
}

/**
 * Write NAME="value" into the key's `.env`, made when it is missing. The key's first
 * line or placeholder takes the new line and every later assignment drops, then the file
 * converges through the marker engine (env-order.js), or stays as edited when that declines.
 *
 * @param {object} context - Handler context ({ brandRoot, companyRoot })
 * @param {string} name - Env var name, e.g. 'CSC_KEY_PASSWORD'
 * @param {string} value - Value to persist
 * @returns {string} The place it was written to, as a line names it
 */
function writeEnvValue(context, name, value) {
  const { root, place } = envHome(context, name);
  // envLine is the serializer SSOT (@omega.js/config); setEnvLines is the key-line grammar
  const envContent = setEnvLines(readEnv(root), { [name]: envLine(name, value) });
  const converged = convergeEnv(envContent).content;
  // One line cannot show it all: a trailing backslash can run into the next
  assertEnvReadsBack(converged, { [name]: value });
  jetpack.write(join(root, ENV_FILE), converged);

  return place;
}

/**
 * Mint one of OMEGA's own generated keys into its `.env` and into the
 * run's env, so the same run that minted it can use it. Values are never
 * printed: the line names the key only.
 * @param {object} context - Handler context ({ brandRoot, companyRoot })
 * @param {string} name - An env-schema `generated:` key, e.g. 'OMEGA_WEBHOOK_KEY'
 * @param {object} [options]
 * @param {string} [options.indent] - Leading spaces for the success line, so a
 *   service-level caller and an operation-level one both sit at their own depth
 * @param {object} [options.env] - The run's environment, which the key lands in (default: process.env)
 * @returns {string} The minted value
 */
function mintGeneratedKey(context, name, options = {}) {
  const { env = process.env } = options;
  const generate = generatedEnvKeys()[name];
  if (!generate) {
    // Programmer error: only the env schema says what OMEGA can mint, so a
    // name that is not in that set has no generator and never will
    throw new Error(`${name} is not a generated env key: nothing can mint it`);
  }

  const value = generate();
  const place = writeEnvValue(context, name, value);
  env[name] = value;
  console.log(`${options.indent ?? '      '}${chalk.green('✓')} ${name} minted into ${place}`);

  return value;
}

/**
 * Read a generated key an operation needs. Its service's setup mints the key
 * through the shared contract before any operation runs, so an absent key here
 * is broken wiring and fails the run, naming the service whose setup missed it.
 * @param {object} env - The run's environment
 * @param {string} name - An env-schema `generated:` key, e.g. 'OMEGA_WEBHOOK_KEY'
 * @param {string} service - The service whose setup mints it, e.g. 'payment'
 * @returns {string} The key's value
 * @throws {Error} When the key is absent
 */
function requireGeneratedKey(env, name, service) {
  if (!env[name]) {
    throw new Error(`${name} absent after the ${service} setup ran: its REQUIRES entry or its requestServiceInput call is missing`);
  }

  return env[name];
}

module.exports = { writeEnvValue, envHome, addByHand, mintGeneratedKey, requireGeneratedKey };
