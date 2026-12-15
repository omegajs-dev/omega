/**
 * The machine half of the omega plugin: what Claude Code on this machine has
 * registered and installed for the user. The machine's `omega` marketplace is
 * its own: it is added from GitHub only when missing, and a record that exists
 * is never moved or removed, wherever it points. Every call into Claude Code
 * goes through the injected runner `execFn(file, args, options)`, which returns
 * stdout and throws on a failed command; the default is execFileSync on the
 * real `claude`. No `claude` on the machine means nothing to read or change.
 */
const { execFileSync } = require('node:child_process');
const { compareVersions, parseVersion } = require('@omega.js/devkit/update');

const { MARKETPLACE_NAME, PLUGIN_ID, PLUGIN_REPO, SPARSE_PATHS } = require('./claude-settings.js');

/**
 * The line `omega manage` prints while the plugin is not installed: the
 * marketplace add only on a machine with no `omega` record.
 *
 * @param {{ source: string|null }} state - machinePluginState's answer
 * @returns {string}
 */
function installHint({ source }) {
  const install = `claude plugin install ${PLUGIN_ID}`;
  return `Claude plugin not installed on this machine. Run: ${source ? install : `claude plugin marketplace add ${PLUGIN_REPO} && ${install}`}`;
}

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

function hasClaude(host) {
  try {
    claude(host, ['--version']);
    return true;
  } catch {
    return false;
  }
}

/**
 * Every record the machine reads: the marketplace records and the user-scope
 * installs.
 *
 * @param {{ execFn: Function, env: object }} host - hostOf's answer
 * @returns {{ claude: boolean, marketplaces: object[], installs: object[] }}
 */
function readMachine(host) {
  if (!hasClaude(host)) {
    return { claude: false, marketplaces: [], installs: [] };
  }
  const marketplaces = JSON.parse(claude(host, ['plugin', 'marketplace', 'list', '--json']));
  const installs = JSON.parse(claude(host, ['plugin', 'list', '--json'])).filter((entry) => entry.scope === 'user');
  return { claude: true, marketplaces, installs };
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
 * @returns {{ claude: boolean, source: string|null, version: string|null, marketplaces: object[], installs: object[] }}
 *   source: where the `omega` record points (`github`, `directory`, ...);
 *   version: the user-scope `omega@omega` install; marketplaces and installs:
 *   the records read, so the state can be handed to ensureMachinePlugin as `machine`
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
 * Is the installed copy behind the family? A version that is not a release
 * number (a commit id from before the plugin carried one) is behind too.
 */
function isBehind(installed, familyVersion) {
  return !parseVersion(installed) || compareVersions(installed, familyVersion) < 0;
}

/**
 * Install or update the plugin for the user: `omega` added from GitHub when
 * the machine has no record of that name, `omega@omega` installed, and an
 * install older than the family updated with the two update commands.
 *
 * @param {{ execFn?: Function, env?: object, familyVersion?: string, machine?: object }} options
 *   execFn and env: as hostOf takes them; machine: the state already read
 *   (machinePluginState's), so the call acts on it and reads again only after an add
 * @returns {{ claude: boolean, actions: string[] }} - actions: `registered`, `installed`, `updated`
 */
function ensureMachinePlugin({ execFn, env, familyVersion, machine: read }) {
  const host = hostOf({ execFn, env });
  let machine = read || readMachine(host);
  if (!machine.claude) {
    return { claude: false, actions: [] };
  }

  const actions = [];
  if (!findRecord(machine, MARKETPLACE_NAME)) {
    claude(host, ['plugin', 'marketplace', 'add', PLUGIN_REPO, '--sparse', ...SPARSE_PATHS]);
    actions.push('registered');
    machine = readMachine(host);
  }

  const install = findInstall(machine, PLUGIN_ID);
  if (!install) {
    claude(host, ['plugin', 'install', PLUGIN_ID, '--scope', 'user']);
    actions.push('installed');
  } else if (familyVersion && isBehind(install.version, familyVersion)) {
    claude(host, ['plugin', 'marketplace', 'update', MARKETPLACE_NAME]);
    claude(host, ['plugin', 'update', PLUGIN_ID, '--scope', 'user']);
    actions.push('updated');
  }

  return { claude: true, actions };
}

module.exports = {
  installHint,
  machinePluginState,
  ensureMachinePlugin,
};
