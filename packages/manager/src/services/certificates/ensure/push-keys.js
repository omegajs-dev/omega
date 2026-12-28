/**
 * Ensure the team's push key is held for each environment an app of the brand is sent to in,
 * and that the desktop apps on this computer can find it.
 *
 * Apple has no API for one, so a key is made by a person, once for the whole team. Before he is
 * asked it is looked for in the signing folder, in this computer's own copy, and in the key of
 * the other environment, since an older one works in both. A key that is there is never asked
 * about again. It reaches a backend by its build and its deploy (@omega.js/devkit/push-keys).
 * Every outcome: docs/manager/certificates.md.
 */
const { basename, dirname } = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const jetpack = require('fs-jetpack');
const chalk = require('chalk').default;
const { APPLE_PUSH_ENVIRONMENTS, companyBrandId, pushEnvironments } = require('@omega.js/config');
const { createPushClient } = require('@omega.js/devkit/apns');
const { PUSH_KEY_NAMES, computerPushKeys, findPushKey, typedKeyProblem } = require('@omega.js/devkit/push-keys');

const { writeEnvValue } = require('../../../lib/env-secret.js');
const { canPrompt, dryRunPlan } = require('../../../lib/run-gates.js');
const { validateKey, verdictLine } = require('../lib/push-key-check.js');
const { PUSH_KEYS_URL, environmentLabel, runPushKeyWalkthrough } = require('../lib/push-key-walkthrough.js');

const say = (line) => console.log(`      ${line}`);
const warn = (line) => say(`${chalk.yellow('⚠')} ${line}`);

/**
 * What a key is called at Apple: the company's name, then `Push`, then the environment. Apple's
 * form takes letters, digits and spaces alone.
 *
 * @param {object} brandConfig
 * @param {string} environment
 * @returns {string} e.g. `Acme Push Sandbox`
 */
function keyNameOf({ company, brand }, environment) {
  const owner = String(company?.name || brand?.name || brand?.id).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

  return `${owner} Push ${environmentLabel(environment)}`;
}

/**
 * Save the id of a key that is in its place, for the run and every later one. The id of a file in
 * the brand's own folder stays in the brand: any other brand would look for that file in vain.
 *
 * @returns {{ file: string, place: string }} The key's file, and where its id is, as a line names it
 */
function saveId({ brandRoot, companyRoot, signingFile }, environment, keyId, env) {
  const names = PUSH_KEY_NAMES[environment];
  const { path: file, level } = signingFile(names.key, { keyId });
  const place = writeEnvValue(level === 'brand' ? { brandRoot } : { brandRoot, companyRoot }, names.id, keyId);
  env[names.id] = keyId;

  return { file, place };
}

/** Save a key's id, and say where the key is. */
function keep(context, environment, keyId, env) {
  const { file, place } = saveId(context, environment, keyId, env);
  say(`${chalk.green('✓')} Kept ${chalk.cyan(basename(file))}, the ${environment} push key, in ${chalk.gray(dirname(file))}, its id in ${place}`);
}

/**
 * Take a key over from this computer's own copy, so a second computer never makes a second key.
 *
 * @returns {boolean} Whether the copy holds the key this brand looks for: its team's, and of the id it names, if any
 */
function takeOver(context, { environment, held, computer, teamId, env }) {
  const copy = computer.read()[environment];
  if (!copy?.key || copy.teamId !== teamId || (held.keyId && held.keyId !== copy.keyId)) return false;

  if (context.options?.dryRun) {
    dryRunPlan(`take the ${environment} push key ${copy.keyId} over from ${computer.file}`);
    return true;
  }

  jetpack.write(context.signingFile(PUSH_KEY_NAMES[environment].key, { keyId: copy.keyId }).home, copy.key, { mode: 0o600 });
  if (!held.keyId) saveId(context, environment, copy.keyId, env);
  say(`${chalk.green('✓')} Took the ${environment} push key ${chalk.cyan(copy.keyId)} over from ${chalk.gray(computer.file)}`);
  return true;
}

/**
 * Get a key with the person at the keyboard: the one held for the other environment when Apple
 * takes it here too, else a new one.
 *
 * @returns {Promise<boolean|null>} Whether a key is held now. null when Apple did not say whether
 *   the held one works here: a team has room for two keys alone, so no page opens for a second
 */
async function getKey(context, { environment, topic, find, teamId, env }) {
  const { pushOrigins: origins, appleSecrets, brandConfig, signingFile } = context;
  const taken = [appleSecrets?.keyId, env.APPLE_API_KEY_ID].filter(Boolean);

  const other = find(APPLE_PUSH_ENVIRONMENTS.find((name) => name !== environment));
  if (other.path) {
    const key = { key: jetpack.read(other.path), keyId: other.keyId, teamId };
    const answer = await validateKey({ ...key, environment, topic, client: createPushClient({ keys: { [environment]: key }, origins }) });
    if (answer.works) {
      keep(context, environment, other.keyId, env);
      return true;
    }

    const verdict = verdictLine(basename(other.path), environment, answer);
    if (answer.works === null) {
      warn(`${verdict}. The next run asks again`);
      return null;
    }
    say(chalk.dim(`→ ${verdict}`));
    taken.push(other.keyId);
  }

  const made = await runPushKeyWalkthrough({
    environment, topic, keyName: keyNameOf(brandConfig, environment), signingFile, taken, teamId, origins, env,
  });
  if (made) keep(context, environment, made.keyId, env);

  return Boolean(made);
}

/**
 * Write this computer's own copy of the keys its desktop apps send with, where one changed.
 *
 * @returns {string[]} What to warn of, for the summary
 */
function writeCopy(context, { find, computer, teamId }) {
  const { brandConfig, brandId, companyRoot, options = {} } = context;
  const warnings = [];
  const keys = {};

  for (const { environment } of pushEnvironments(brandConfig, { from: 'desktop' })) {
    const held = find(environment);
    if (!held.path) continue;

    // The copy serves every brand of the company, so a key one brand keeps to itself stays out
    if (companyRoot && held.level === 'brand') {
      warn(`${brandId} keeps a ${environment} push key of its own, so its desktop app cannot send: ${computer.file} is for the company's key`);
      warnings.push(`the ${environment} push key is the brand's own, and its desktop app cannot send`);
      continue;
    }
    keys[environment] = { key: jetpack.read(held.path), keyId: held.keyId, teamId };
  }

  if (Object.keys(keys).length === 0) return warnings;

  const kept = computer.read();
  const changed = Object.keys(keys).filter((environment) => !isDeepStrictEqual(kept[environment], keys[environment]));
  if (changed.length > 0 && options.dryRun) {
    dryRunPlan(`write the ${changed.join(' and ')} push key to ${computer.file}, for the desktop apps on this computer`);
    return warnings;
  }

  computer.write(keys);
  say(`${chalk.green('✓')} This computer sends as ${chalk.cyan(companyBrandId(brandConfig))}: ${chalk.gray(computer.file)}`);
  return warnings;
}

module.exports = async (context) => {
  const { brandConfig, brandRoot, companyRoot = null, appleSecrets, options = {} } = context;
  const { env = process.env, dryRun = false } = options;

  const wanted = pushEnvironments(brandConfig);
  if (wanted.length === 0) {
    say(chalk.dim('⊘ No app is sent to: no push key is needed'));
    return;
  }

  const teamId = appleSecrets?.teamId || env.APPLE_TEAM_ID;
  const computer = computerPushKeys(companyBrandId(brandConfig), { env });
  const find = (environment) => findPushKey({ environment, brandRoot, companyRoot, env });
  const fromBackend = pushEnvironments(brandConfig, { from: 'backend' }).map(({ environment }) => environment);
  const warnings = [];
  const byHand = [];

  for (const { environment, topic } of wanted) {
    const held = find(environment);
    if (held.path) {
      say(`${chalk.green('✓')} ${environment} push key ${chalk.cyan(held.keyId)}${held.level === 'company' ? ` ${chalk.dim('(reused from company)')}` : ''}`);
      continue;
    }

    let got = takeOver(context, { environment, held, computer, teamId, env });
    if (!got && held.keyId) {
      const { id, key } = PUSH_KEY_NAMES[environment];
      warn(`No file for the ${environment} push key ${held.keyId} at ${held.places.join(' or ')}: copy ${basename(context.signingFile(key, { keyId: held.keyId }).home)} there from the computer that has it, or delete the ${id} line in the .env to be asked for a new one`);
      warnings.push(`the file of the ${environment} push key is not here`);
      continue;
    }

    if (!got && dryRun) {
      dryRunPlan(`ask for the ${environment} push key, made by a person at ${PUSH_KEYS_URL}`);
      continue;
    }

    if (!got && canPrompt(options)) got = await getKey(context, { environment, topic, find, teamId, env });
    if (got === null) {
      warnings.push(`Apple did not say whether the held push key works for ${environment}`);
      continue;
    }
    if (!got) {
      const { id, key } = PUSH_KEY_NAMES[environment];
      warn(`No ${environment} push key: Apple has no API for one, so a person makes it once for the team at ${chalk.cyan(PUSH_KEYS_URL)}`);
      say(`${chalk.gray('→')} Run manage in a terminal, or save the file as ${chalk.gray(context.signingFile(key, { keyId: '<id>' }).home)} and its id as ${id}`);
      warnings.push(`no ${environment} push key`);
      byHand.push(environment);
      continue;
    }

    if (!dryRun && fromBackend.includes(environment)) {
      say(`${chalk.gray('→')} The live backend gets the ${environment} push key with its next omega deploy`);
    }
  }

  // A value typed by hand wins over the kept file, so one that is no key would reach the backend
  for (const { key, reason } of fromBackend.map((environment) => typedKeyProblem(environment, env)).filter(Boolean)) {
    warn(`${key} cannot be used: ${reason}`);
    warnings.push(`the value typed for ${key} is not readable`);
  }

  warnings.push(...writeCopy(context, { find, computer, teamId }));
  if (warnings.length === 0) return;

  return {
    status: 'warned',
    reason: warnings.join('; '),
    ...(byHand.length > 0 ? { output: { pushKeys: { needsInteractive: `make the ${byHand.join(' and ')} push key at Apple` } } } : {}),
  };
};
