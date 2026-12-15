/**
 * Which SHAPE this backend target runs and deploys as: `firebase` (Cloud Functions,
 * the default) or `custom` (the same Express app on `PORT`, on a container host).
 * The switch is the brand's config, `targets.backend.projectType`, read by the
 * runtime and the CLI alike (docs/backend/index.md § Custom-server mode).
 *
 * The lists below are the ONE home of what custom mode takes away: the Firebase
 * verbs, the files and checks only they read, and the scripts that run them.
 */
const chalk = require('chalk').default;

const { hasOmegaConfig, loadConfig, backendProjectType, targetNameFromDir } = require('@omega.js/config');
const { projectScripts } = require('@omega.js/devkit/verb-scripts');
const { missingMachineTools, machineToolLine } = require('@omega.js/devkit/machine-tools');
// The framework's own manifest: its `projectScripts` are the target scripts the
// verb table cannot derive.
const { PACKAGE_JSON } = require('../../utils/package-root.js');

// verb → what replaces it in custom mode. A refusal that doesn't name the
// lane is just a wall.
const FIREBASE_ONLY_VERBS = {
  deploy: "a custom backend publishes through its host (Render & co) — put that command in this target's `deploy` script, which the brand-root `omega deploy` runs",
  dev: "there are no Cloud Functions to emulate: this target's own `start` script boots the server on PORT, and the brand-root `omega dev` runs it",
  serve: 'a custom backend runs its own server — `npm start` boots it on PORT',
  emulator: 'there are no Cloud Functions to emulate — `npm start` boots the server on PORT',
};

/**
 * The omega verb a package script runs, or undefined when it runs none.
 *
 * @param {string} command - The script's command.
 * @returns {string|undefined}
 */
function verbOfCommand(command) {
  return (String(command).match(/(?:^|&& )omega (\S+)/) || [])[1];
}

// The target scripts a custom-server backend owns instead of the framework: every
// one whose command runs a verb this mode refuses (its own server, its own host deploy).
const CUSTOM_OWNED_SCRIPTS = Object.entries(projectScripts(PACKAGE_JSON))
  .filter(([, command]) => FIREBASE_ONLY_VERBS[verbOfCommand(command)])
  .map(([key]) => key);

// The files the scaffold writes ONLY for the Firebase lane: firebase.json and the
// rules sources it points at, which a custom backend would only delete. Skipped,
// never removed: an existing custom project keeps whatever it authored.
const FIREBASE_ONLY_SCAFFOLD = ['firebase.json', 'firestore.rules', 'database.rules.json'];

// The setup CHECKS that exist only for that lane: every firebase.json check,
// the rules and index seeds, and the machine tools the emulators and the
// Functions deploy run on. Module names under src/cli/commands/setup-tests/,
// which is where the registry resolves them.
const FIREBASE_ONLY_SETUP_CHECKS = [
  'is-firebase-project',
  'firestore-rules-in-json',
  'firestore-indexes-in-json',
  'realtime-rules-in-json',
  'storage-rules-in-json',
  'remoteconfig-template-in-json',
  'emulator-config',
  'hosting-rewrites',
  'hosting-folder',
  'firestore-rules-file',
  'firestore-indexes-file',
  'firestore-indexes-required',
  'realtime-rules-file',
  'storage-rules-file',
  'java-installed',
  'firebase-cli',
];

/**
 * The project type of the backend target at `targetRoot`.
 *
 * A missing, unreadable or unparseable config reads 'firebase': that is the
 * default, so it changes nothing, and the config problem itself belongs to the
 * lane that loads it properly (the target checks), not to a shape question.
 *
 * @param {string} targetRoot - The backend target root.
 * @param {object} [options]
 * @param {object} [options.env] - The environment the config is resolved in (default: process.env).
 * @returns {'firebase'|'custom'}
 */
function resolveProjectType(targetRoot, { env = process.env } = {}) {
  try {
    if (!hasOmegaConfig(targetRoot)) return 'firebase';
    return backendProjectType(loadConfig(targetRoot, 'backend', { env }).config);
  } catch {
    return 'firebase';
  }
}

/**
 * @param {string} targetRoot - The backend target root.
 * @param {object} [options] - `env`, as resolveProjectType takes it.
 * @returns {boolean} True when this backend runs as a custom server.
 */
function isCustomProject(targetRoot, options) {
  return resolveProjectType(targetRoot, options) === 'custom';
}

/**
 * The package scripts THIS framework owns for the target at `targetRoot`, the ONE
 * home of it. In custom mode, all but the keys whose verbs that mode refuses: those
 * are the BRAND's (its own server command, its own host deploy), never written.
 *
 * @param {string} targetRoot - The backend target root.
 * @param {object} [options] - `env`, as resolveProjectType takes it.
 * @returns {Object} Script key to the command this framework owns it as.
 */
function frameworkOwnedScripts(targetRoot, options) {
  const declared = projectScripts(PACKAGE_JSON);
  if (!isCustomProject(targetRoot, options)) return declared;

  return Object.fromEntries(Object.entries(declared).filter(([key]) => !CUSTOM_OWNED_SCRIPTS.includes(key)));
}

/**
 * The gate every Firebase-only verb opens with. When this target runs in
 * custom mode it prints the refusal (the mode, and the lane that replaces this
 * verb) and returns true; the caller returns exit code 1 at once, since these verbs
 * are chained in package scripts and fanned out by the manager, where a refusal that
 * read green would look like a deploy that happened.
 * @param {string} targetRoot - The backend target root.
 * @param {keyof FIREBASE_ONLY_VERBS} verb - The verb being refused.
 * @param {object} [options] - `env`, as resolveProjectType takes it.
 * @returns {boolean} True when the caller must stop.
 */
function refuseWhenCustom(targetRoot, verb, options) {
  if (!isCustomProject(targetRoot, options)) return false;

  console.log(chalk.yellow(`\n⊘ omega ${verb}: this backend runs \`projectType: 'custom'\` (config/omega.json5 → targets.backend) — ${FIREBASE_ONLY_VERBS[verb]}.`));
  return true;
}

/**
 * The machine tools the backend target at `targetRoot` misses, from devkit's
 * one list: a custom backend needs none.
 *
 * @param {string} targetRoot - The backend target root.
 * @param {object} [options] - `env`, the one the config is resolved in and each tool is found on.
 * @returns {Array<object>} The missingMachineTools rows.
 */
function missingBackendTools(targetRoot, options) {
  return missingMachineTools([{ name: targetNameFromDir(targetRoot) || 'backend', type: 'backend', projectType: resolveProjectType(targetRoot, options) }], options);
}

/**
 * The gate a verb that cannot run without a machine tool opens with: each
 * missing one of `names` prints its line and it returns true; the caller
 * returns exit code 1 at once.
 *
 * @param {string} targetRoot - The backend target root.
 * @param {string} verb - The verb being refused.
 * @param {string[]} names - The tools this verb runs.
 * @param {object} [options] - `env`, as missingBackendTools takes it.
 * @returns {boolean} True when the caller must stop.
 */
function refuseWhenToolsMissing(targetRoot, verb, names, options) {
  const misses = missingBackendTools(targetRoot, options).filter((miss) => names.includes(miss.name));
  if (misses.length === 0) return false;

  misses.forEach((miss) => console.log(chalk.yellow(`\n⊘ omega ${verb}: ${machineToolLine(miss)}`)));
  return true;
}

module.exports = { resolveProjectType, isCustomProject, refuseWhenCustom, missingBackendTools, refuseWhenToolsMissing, frameworkOwnedScripts, verbOfCommand, FIREBASE_ONLY_VERBS, FIREBASE_ONLY_SCAFFOLD, FIREBASE_ONLY_SETUP_CHECKS, CUSTOM_OWNED_SCRIPTS };
