/**
 * The machine half of the omega plugin: what Claude Code on this machine has
 * registered, installed and turned on for the user. Every call into Claude
 * Code goes through the injected runner `execFn(file, args, options)`, which
 * returns stdout and throws on a failed command; the default is execFileSync
 * on the real `claude`. The developer default is set in
 * the user settings file, in the same shape a linked brand's private file
 * carries. No `claude` on the machine means nothing to read or change.
 */
const { execFileSync } = require('node:child_process');
const os = require('node:os');
const { join } = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { compareVersions, parseVersion } = require('@omega.js/devkit/update');

const {
  MARKETPLACE_KEY,
  PLUGIN_KEY,
  MARKETPLACE_NAME,
  LOCAL_MARKETPLACE_NAME,
  PLUGIN_ID,
  LOCAL_PLUGIN_ID,
  PLUGIN_REPO,
  SPARSE_PATHS,
  LOCAL_MANIFEST,
  readSettings,
  writeSettings,
  withLocal,
} = require('./claude-settings.js');

// The line `omega manage` prints while the published copy is not installed.
const INSTALL_HINT = `Claude plugin not installed on this machine. Run: claude plugin marketplace add ${PLUGIN_REPO} && claude plugin install ${PLUGIN_ID}`;

/**
 * The machine a call reads: the runner, and the environment `claude` runs in
 * and is found on. Every helper below takes this one answer.
 *
 * @param {{ execFn?: Function, env?: object }} options - execFn: `(file, args, options) => stdout`
 * @returns {{ execFn: Function, env: object }}
 */
function hostOf({ execFn = execFileSync, env = process.env }) {
  return { execFn, env };
}

/**
 * Run `claude` on the injected runner.
 *
 * @param {{ execFn: Function, env: object }} host - hostOf's answer
 * @param {string[]} args - Arguments after `claude`
 * @returns {string} - stdout
 */
function claude({ execFn, env }, args) {
  return execFn('claude', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env });
}

/**
 * The user settings file: `CLAUDE_CONFIG_DIR` when set, else `~/.claude`.
 *
 * @param {{ env: object }} host - hostOf's answer
 * @returns {string}
 */
function userSettingsFile({ env }) {
  return join(env.CLAUDE_CONFIG_DIR || join(os.homedir(), '.claude'), 'settings.json');
}

function hasClaude(host) {
  try {
    claude(host, ['--version']);
    return true;
  } catch {
    return false;
  }
}

/**
 * Every record the machine reads: the marketplace records, the user-scope
 * installs, and whether the user default is the local copy.
 *
 * @param {{ execFn: Function, env: object }} host - hostOf's answer
 * @returns {{ claude: boolean, marketplaces: object[], installs: object[], localDefault: boolean }}
 */
function readMachine(host) {
  if (!hasClaude(host)) {
    return { claude: false, marketplaces: [], installs: [], localDefault: false };
  }
  const marketplaces = JSON.parse(claude(host, ['plugin', 'marketplace', 'list', '--json']));
  const installs = JSON.parse(claude(host, ['plugin', 'list', '--json'])).filter((entry) => entry.scope === 'user');
  const { settings } = readSettings(userSettingsFile(host));
  const localDefault = Boolean(settings
    && settings[MARKETPLACE_KEY]?.[LOCAL_MARKETPLACE_NAME]
    && settings[PLUGIN_KEY]?.[LOCAL_PLUGIN_ID] === true);
  return { claude: true, marketplaces, installs, localDefault };
}

function findRecord(machine, name) {
  return machine.marketplaces.find((record) => record.name === name) || null;
}

function findInstall(machine, id) {
  return machine.installs.find((entry) => entry.id === id) || null;
}

/**
 * The machine-wide state of the omega plugin for this user.
 *
 * @param {{ execFn?: Function, env?: object }} [options] - as hostOf takes them
 * @returns {{ claude: boolean, source: string|null, version: string|null, localDefault: boolean, marketplaces: object[], installs: object[] }}
 *   source: where the `omega` record points (`github`, `directory`, ...);
 *   version: the user-scope `omega@omega` install; localDefault: the user
 *   settings turn the local copy on; marketplaces and installs: the records
 *   read, so the state can be handed to ensureMachinePlugin as `machine`
 */
function machinePluginState({ execFn, env } = {}) {
  const machine = readMachine(hostOf({ execFn, env }));
  const record = findRecord(machine, MARKETPLACE_NAME);
  const install = findInstall(machine, PLUGIN_ID);
  return {
    ...machine,
    source: record ? record.source : null,
    version: install ? install.version : null,
  };
}

/**
 * Register a marketplace for the user from a new source. A name the user
 * settings already declare from another source refuses the add, so that
 * declaration goes first (taking its install with it); a record only a
 * project declared moves on the add itself.
 */
function registerMarketplace(host, name, record, addArgs) {
  if (record) {
    try {
      claude(host, ['plugin', 'marketplace', 'remove', name, '--scope', 'user']);
    } catch {
      // Not declared at user scope: the add below moves the record itself.
    }
  }
  claude(host, ['plugin', 'marketplace', 'add', ...addArgs]);
}

function isPublishedRecord(record) {
  return Boolean(record) && record.source === 'github' && record.repo === PLUGIN_REPO;
}

/**
 * Install the published copy for the user. An install turns it on for the
 * user, so on a machine whose default is the local copy it goes off again.
 */
function installPublished(host, machine) {
  claude(host, ['plugin', 'install', PLUGIN_ID, '--scope', 'user']);
  if (machine.localDefault) {
    claude(host, ['plugin', 'disable', PLUGIN_ID, '--scope', 'user']);
  }
}

/**
 * The one move of `omega` onto GitHub: the record re-registered from the
 * published repo, and an install the move took with it put back.
 *
 * @param {{ execFn: Function, env: object }} host - hostOf's answer
 * @param {object} machine - What readMachine read before the move
 * @returns {string[]} - `registered` or `moved`, then `installed` when put back
 */
function movePublished(host, machine) {
  const record = findRecord(machine, MARKETPLACE_NAME);
  registerMarketplace(host, MARKETPLACE_NAME, record, [PLUGIN_REPO, '--sparse', ...SPARSE_PATHS]);
  if (!record) {
    return ['registered'];
  }
  if (!findInstall(machine, PLUGIN_ID)) {
    return ['moved'];
  }
  installPublished(host, machine);
  return ['moved', 'installed'];
}

/**
 * Is the installed copy behind the family? A version that is not a release
 * number (a commit id from before the plugin carried one) is behind too.
 */
function isBehind(installed, familyVersion) {
  return !parseVersion(installed) || compareVersions(installed, familyVersion) < 0;
}

/**
 * Install or update the published copy for the user: `omega` registered from
 * GitHub (moving a record that points anywhere else), `omega@omega` installed,
 * and an install older than the family updated with the two update commands.
 *
 * @param {{ execFn?: Function, env?: object, familyVersion?: string, machine?: object }} options
 *   execFn and env: as hostOf takes them; machine: the state already read
 *   (machinePluginState's), so the call acts on it and reads again only after a move
 * @returns {{ claude: boolean, actions: string[] }} - actions: `registered`, `moved`, `installed`, `updated`
 */
function ensureMachinePlugin({ execFn, env, familyVersion, machine: read }) {
  const host = hostOf({ execFn, env });
  let machine = read || readMachine(host);
  if (!machine.claude) {
    return { claude: false, actions: [] };
  }

  const actions = [];
  if (!isPublishedRecord(findRecord(machine, MARKETPLACE_NAME))) {
    actions.push(...movePublished(host, machine));
    machine = readMachine(host);
  }

  const install = findInstall(machine, PLUGIN_ID);
  if (!install) {
    installPublished(host, machine);
    actions.push('installed');
  } else if (familyVersion && isBehind(install.version, familyVersion)) {
    claude(host, ['plugin', 'marketplace', 'update', MARKETPLACE_NAME]);
    claude(host, ['plugin', 'update', PLUGIN_ID, '--scope', 'user']);
    actions.push('updated');
  }

  return { claude: true, actions };
}

/**
 * The omega developer's switch. An `omega` record from anywhere but GitHub
 * moves there first, so one name never has two sources. Then `omega-local`
 * is registered at this checkout's manifest, and the user settings turn it on
 * and `omega@omega` off. A live brand still loads the published copy, because
 * its committed settings turn it on over the user default.
 *
 * @param {{ execFn?: Function, env?: object, monorepoRoot: string }} options
 * @returns {{ claude: boolean, actions: string[], settings: 'written'|'present'|'invalid'|null, warning?: string }}
 *   actions: `moved`, `installed` (the published copy), `registered-local`;
 *   warning: the first line of a failed `claude` call
 */
function ensureLocalDefault({ execFn, env, monorepoRoot }) {
  const host = hostOf({ execFn, env });
  const machine = readMachine(host);
  if (!machine.claude) {
    return { claude: false, actions: [], settings: null };
  }

  const actions = [];
  let warning = null;
  try {
    const published = findRecord(machine, MARKETPLACE_NAME);
    if (published && !isPublishedRecord(published)) {
      actions.push(...movePublished(host, machine));
    }
    const manifest = join(monorepoRoot, LOCAL_MANIFEST);
    const local = findRecord(machine, LOCAL_MARKETPLACE_NAME);
    if (!local || local.source !== 'file' || local.path !== manifest) {
      registerMarketplace(host, LOCAL_MARKETPLACE_NAME, local, [manifest]);
      actions.push('registered-local');
    }
  } catch (error) {
    // A failing `claude` is the machine's: the settings still name the local
    // copy, and the caller warns.
    warning = String(error.message).split('\n')[0];
  }

  return { claude: true, actions, settings: writeLocalDefault(host, monorepoRoot), ...(warning ? { warning } : {}) };
}

/**
 * The user settings turn the local copy of one checkout on and the published
 * copy off. A file that does not parse is never overwritten.
 *
 * @returns {'written'|'present'|'invalid'}
 */
function writeLocalDefault(host, monorepoRoot) {
  const file = userSettingsFile(host);
  const { settings } = readSettings(file);
  if (settings === null) {
    return 'invalid';
  }
  const next = withLocal(settings, monorepoRoot);
  if (isDeepStrictEqual(next, settings)) {
    return 'present';
  }
  writeSettings(file, next);
  return 'written';
}

module.exports = {
  INSTALL_HINT,
  machinePluginState,
  ensureMachinePlugin,
  ensureLocalDefault,
};
