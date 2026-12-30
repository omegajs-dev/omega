/**
 * Which Actions secrets of a brand's repo omega sends for no target. It only reads.
 *
 * What the files on THIS computer send is worked out for the WHOLE brand each time, by the
 * functions the send asks, so a deploy of one target never costs another its key. While those
 * files are not plainly the brand's whole set, every key stays. While they are, a key no file
 * here gives stays only where a target is sent it and something still needs it (neededKeys).
 * The rule, in a brand's words: docs/shared/deploys.md § What GitHub keeps of your keys.
 */
const fs = require('node:fs');
const path = require('node:path');

const {
  CUSTOM_TARGET_TYPE, EDGE_KEY, ENV_SCHEMA, TARGET_TYPE_ROWS, backendProjectType, companyBrandId, connectionEnvKeys, envFileValues, envLevelFiles, envSchemaEntry,
  isConnectionOn, isMadeByOmega, loadConfig, namedServiceKeys, publishSecretKeys, resolveBrandRoot, resolveCompany, resolveConfigPath, targetEntries, targetNameFromDir,
} = require('@omega.js/config');
const { buildSecretArgs, listActionsSecrets, ghLine } = require('./actions-secrets.js');
const { isCI } = require('./ci.js');
const { ENV_FILE } = require('./env-file.js');
const { readOrigin } = require('./git-remote.js');
const { frameworkPackagesOf } = require('./local.js');
const { productionConfig } = require('./target-seams.js');
const { missingRequiredSecrets, secretsRepo, sentSecretNames } = require('./target-secrets.js');

/** What an error says on its first line. */
const firstLine = (error) => error.message.split('\n', 1)[0];

/** Whether the folder holds a brand's targets: a framework used alone has none, and is its own root. */
const hasTargetsFolder = (root) => fs.existsSync(path.join(root, 'targets'));

/** Whether a file is there as a link alone, the file it names gone. */
const linksToNothing = (file) => Boolean(fs.lstatSync(file, { throwIfNoEntry: false })) && !fs.existsSync(file);

/**
 * What a level's `.env` is as a list to delete by.
 * @param {string|null} dir - The level's folder, null for one that is not here.
 * @returns {'missing'|'empty'|'whole'} `missing`: not there, or not to be read. `empty`: no key in
 *   it but the ones omega writes by itself, which a fresh copy gets on its first walk.
 */
function envListAt(dir) {
  if (!dir) return 'missing';

  let content;
  try {
    content = fs.readFileSync(path.join(dir, ENV_FILE), 'utf8');
  } catch {
    return 'missing';
  }

  return Object.keys(envFileValues(content)).every(isMadeByOmega) ? 'empty' : 'whole';
}

/**
 * The folder under `targets/` that the brand's config does not name and that is sent keys all the
 * same: one with a config of its own, or the very one a deploy runs in.
 * @param {string} root - The brand root.
 * @param {object} config - The brand's production config.
 * @param {string} dir - The folder asked from.
 * @returns {string|undefined} Its name.
 */
function unnamedTarget(root, config, dir) {
  if (!hasTargetsFolder(root)) return undefined;

  const own = targetNameFromDir(dir);
  return fs.readdirSync(path.join(root, 'targets'))
    .filter((name) => !Object.hasOwn(config.targets || {}, name))
    .find((name) => name === own || resolveConfigPath(path.join(root, 'targets', name)));
}

/**
 * Why the files on this computer are not plainly the brand's whole set.
 * @param {string} root - The brand root.
 * @param {object} config - The brand's production config.
 * @param {object} options - `dir`, the folder asked from, and `env`, which names the machine's brand registry.
 * @returns {string|null} Null when they are.
 */
function whyNotWhole(root, config, { dir, env }) {
  if (readOrigin({ dir: root, env }).reason === 'no-git') return 'the brand\'s folder has no git of its own';

  const own = envListAt(root);
  if (own === 'missing') return `the brand has no ${ENV_FILE} on this computer`;
  if (own === 'empty') return `the ${ENV_FILE} holds no key but the ones omega makes`;

  // The company the cascade reads its level from. Without it the send goes on with fewer keys
  const company = resolveCompany(root, undefined, { env });
  if (company.id) {
    const id = companyBrandId({ brand: config.brand, company });
    if (!company.root) return `the company ${id} is not on this computer`;

    const shared = envListAt(company.dir);
    if (shared === 'missing') return `the company ${id} has no ${ENV_FILE} on this computer`;
    if (shared === 'empty') return `the ${ENV_FILE} of the company ${id} holds no key but the ones omega makes`;
  }

  const unnamed = unnamedTarget(root, config, dir);
  return unnamed ? `config/omega.json5 does not name targets/${unnamed}` : null;
}

/**
 * Every target that is sent keys, one with no folder on this computer included. A custom one is
 * sent none, since omega does not know what it needs.
 * @param {string} root - The brand root.
 * @param {object} config - The brand's production config.
 * @returns {Array<{ type: string, dir: string, called: string }>} `called` is its name in a line.
 * @throws {Error} targetEntries's, for an entry with no type.
 */
function sentTargets(root, config) {
  const declared = targetEntries(config).filter(({ type }) => type !== CUSTOM_TARGET_TYPE);

  if (hasTargetsFolder(root)) {
    return declared.map(({ name, type }) => ({ type, dir: path.join(root, 'targets', name), called: `targets/${name}` }));
  }

  // Its manifest is asked too, since its config may name only the backend it talks to, which
  // lives in another repo
  const packages = frameworkPackagesOf(root).map(({ name }) => name);
  const installed = TARGET_TYPE_ROWS.filter(({ framework }) => packages.includes(framework)).map(({ id }) => id);

  return [...new Set([...declared.map(({ type }) => type), ...installed])].map((type) => ({ type, dir: root, called: 'this project' }));
}

/**
 * A production config with no fault in it. The send takes one that does not load for one that owes
 * nothing, and a mistyped key hides what it owes: here either ends the answer.
 * @param {string} dir - A target root, or the brand's.
 * @param {string|undefined} type - The target's type, none for the brand's whole config.
 * @param {object} env - The environment it is resolved in.
 * @returns {object}
 * @throws {Error} The loader's error, or the first one the check found.
 */
function faultlessConfig(dir, type, env) {
  const { config, errors } = loadConfig(dir, type, { environment: 'production', record: false, env });
  if (errors.length > 0) throw new Error(errors[0]);

  return config;
}

/**
 * The keys one target is sent that something still needs, whether a file here gives them or not.
 * @param {object} view - The target's production config.
 * @param {object} options - `type`, the target's; `owed`, the keys its config requires that no
 *   file here gives; `sent`, the ones a send from here holds.
 * @returns {string[]} `.env` names.
 */
function neededKeys(view, { type, owed, sent }) {
  // A row with no kept place holds a path that is only ever typed: a line like any other
  const byRow = ENV_SCHEMA.filter(({ heldAt, deployReads }) => heldAt?.brand || deployReads).map(({ name }) => name);
  const pairs = Object.keys(view.connections || {}).filter((name) => isConnectionOn(view, name)).flatMap((name) => Object.values(connectionEnvKeys(name)));
  // Whatever the rest of the config says by now, a live Firebase backend asks for the key it
  // holds until its next deploy, and only this name in GitHub's list stops one without it
  const edge = backendProjectType(view) === 'firebase' ? [EDGE_KEY] : [];

  const needed = [...owed, ...namedServiceKeys(view), ...byRow, ...pairs, ...edge];
  // A certificate this computer sends needs its password as much as one that stays
  const passwords = [...needed, ...sent].map((name) => envSchemaEntry(name)?.openedWith).filter(Boolean);

  // Only what omega sends this target: a pair is in the set by its name alone, as a family's is
  const sendable = new Set(publishSecretKeys(type, { values: Object.fromEntries(needed.map((name) => [name, ''])) }));
  return [...needed, ...passwords].filter((name) => sendable.has(name));
}

/**
 * What the files here say of the brand's keys, all its targets together.
 * @param {string} root - The brand root.
 * @param {object} config - The brand's production config.
 * @param {Array<object>} targets - sentTargets's.
 * @param {object} options - `env`, the environment the files are resolved in.
 * @returns {{ sent: Set<string>, wanted: Set<string>, fault?: string }} `sent`: the names a send
 *   from here holds. `wanted`: neededKeys's, of every target. `fault`: the first thing that hides
 *   a part.
 */
function brandKeys(root, config, targets, { env }) {
  const sent = new Set();
  const wanted = new Set();
  const faults = [];

  // One used alone may hold its target's keys at the top, which only the load by its type knows
  if (hasTargetsFolder(root)) {
    try {
      faultlessConfig(root, undefined, env);
    } catch (error) {
      faults.push(`config/omega.json5 has a fault (${firstLine(error)})`);
    }
  }
  // Every key at GitHub would be one that no target is sent
  if (targets.length === 0) faults.push('config/omega.json5 names no target that omega sends keys for');

  for (const { type, dir, called } of targets) {
    const spec = { targetDir: dir, target: type, env };
    try {
      const view = faultlessConfig(dir, type, env);

      const dead = envLevelFiles(dir, { environment: 'production', env }).map(({ file }) => file).find(linksToNothing);
      if (dead) throw new Error(`${dead} is a link to nothing`);

      const owed = missingRequiredSecrets(spec).map(({ key }) => key);
      const given = sentSecretNames(spec).filter((name) => !owed.includes(name));
      given.forEach((name) => sent.add(name.toUpperCase()));
      neededKeys(view, { type, owed, sent: given }).forEach((name) => wanted.add(name));
    } catch (error) {
      // The send's own refusal can end on what it did not do, which is no part of why
      const why = firstLine(error).replace(/ Nothing was published\.$/, '');
      faults.push(`the keys of ${called} could not be worked out (${why})`);
    }
  }

  return { sent, wanted, fault: faults[0] };
}

/**
 * The line about the keys that stay because something still needs them, with the command that
 * deletes each. It never sends anybody to `omega manage`, which makes a new value for a key of
 * omega's own and puts it over the one GitHub holds.
 */
function keptLine(repo, names) {
  const byHand = names.map((key) => `gh ${buildSecretArgs({ repo, key, verb: 'delete' }).join(' ')}`).join('; ');

  return `Kept at GitHub for ${repo}, since a target of the brand can still need it and this computer has none to send: ${names.join(', ')}. Copy it here from the computer or the service that has it. To be rid of it, run: ${byHand}`;
}

/**
 * The secrets of a brand's repo that omega sends for no target.
 * @param {object} options
 * @param {string} options.dir - Any folder of the brand.
 * @param {object} [options.env] - The environment `gh` and git run in and the files are resolved in (default: process.env).
 * @param {function} [options.execFn] - Injectable exec for `gh` (tests).
 * @returns {{ repo?: string, stale: string[], kept?: string, reason?: string }} `stale` holds the
 *   names to delete, as GitHub lists them. `kept` is the warning about the ones something still
 *   needs. `reason` says why nothing goes, and is unset where nothing is at stake or the send says
 *   it: on a CI run, with no repo in the config and with no GitHub remote.
 */
function findStaleSecrets({ dir, env = process.env, execFn }) {
  if (isCI(env)) return { stale: [] };

  const root = resolveBrandRoot(dir);
  const config = root && productionConfig({ targetDir: root, env });

  let repo;
  let targets;
  try {
    ({ repo } = secretsRepo({ dir, config, env }));
    targets = repo && sentTargets(root, config);
  } catch (error) {
    return { stale: [], reason: firstLine(error) };
  }
  if (!repo) return { stale: [] };

  let held;
  try {
    held = listActionsSecrets({ repo, execFn, env });
  } catch (error) {
    return { repo, stale: [], reason: `GitHub did not say which it holds (${ghLine(error)})` };
  }

  const { sent, wanted, fault } = brandKeys(root, config, targets, { env });
  // GitHub keeps every name in capitals, whatever the `.env` spells
  const unsent = held.filter((name) => !sent.has(name.toUpperCase()));
  if (unsent.length === 0) return { repo, stale: [] };

  const why = whyNotWhole(root, config, { dir, env }) || fault;
  if (why) return { repo, stale: [], reason: `${why}, so these stay: ${unsent.join(', ')}` };

  const kept = unsent.filter((name) => wanted.has(name));
  return { repo, stale: unsent.filter((name) => !wanted.has(name)), ...(kept.length > 0 ? { kept: keptLine(repo, kept) } : {}) };
}

/**
 * The deed, as a plan, a change and a refusal word it.
 * @param {{ repo: string, stale: string[] }} found - findStaleSecrets's answer.
 * @returns {string} Names alone, as every line here.
 */
function staleDeed({ repo, stale }) {
  return `delete ${stale.length} secret(s) from ${repo} that omega sends for no target: ${stale.join(', ')}`;
}

/**
 * The deed once it is done, for the names that went.
 * @param {{ repo: string, stale: string[] }} done - As staleDeed takes it.
 * @returns {string}
 */
function deletedLine(done) {
  return staleDeed(done).replace(/^delete/, 'Deleted');
}

/**
 * The line of a run that deletes nothing because it cannot tell what may go.
 * @param {string} reason - findStaleSecrets's.
 * @returns {string}
 */
function nothingDeletedLine(reason) {
  return `No secret was deleted from GitHub: ${reason}`;
}

module.exports = { findStaleSecrets, staleDeed, deletedLine, nothingDeletedLine };
