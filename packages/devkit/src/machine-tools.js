/**
 * The machine tools each target type needs that npm does not install: the ONE
 * list, and the one helper that names what an enabled set of targets misses.
 *
 * A brand is checked only for the targets it has turned on. A tool older than
 * its row's `minimum`, or whose version cannot be read, counts as missing. A miss
 * is one line (the tool, the target that needs it, the command that installs it):
 * the wizard, `omega dev`, `omega manage` and `omega status` name it and go
 * on, and only a command that cannot run without the tool refuses with it.
 */
const { execFileSync } = require('child_process');
const { backendProjectType } = require('@omega.js/config');
const { compareVersions } = require('./update.js');

// Each probe RUNS the tool and reads its exit code: macOS ships a `java` stub
// that is on the PATH with no runtime behind it, so a PATH lookup would pass.
const JAVA = {
  name: 'java',
  probe: ['java', '-version'],
  why: 'the Firebase emulators run on it',
  install: {
    darwin: 'brew install openjdk',
    win32: 'winget install Microsoft.OpenJDK.25. Chocolatey works too: choco install openjdk.',
    linux: 'sudo apt install openjdk-25-jdk',
  },
};

// An older one makes no event for a new or deleted account and says nothing, so an
// account made on its emulator gets no record
const FIREBASE = {
  name: 'firebase',
  probe: ['firebase', '--version'],
  minimum: '15.34.1',
  why: 'the emulators and the deploy call it',
  install: {
    darwin: 'npm install -g firebase-tools',
    win32: 'npm install -g firebase-tools',
    linux: 'npm install -g firebase-tools',
  },
};

// No target needs it to RUN, so no list below carries it: the publishing walk
// probes it (missingTool) when it registers the Snap Store name
const SNAPCRAFT = {
  name: 'snapcraft',
  probe: ['snapcraft', '--version'],
  why: 'the manage walk registers the Snap Store name with it',
  install: {
    darwin: 'brew install snapcraft',
    win32: 'sudo snap install snapcraft --classic. Run it inside WSL: snapcraft has no native Windows build.',
    linux: 'sudo snap install snapcraft --classic',
  },
};

// Per target type. An install line OPENS with something a person can paste;
// an alternative follows in a sentence, never spliced into the command.
const MACHINE_TOOLS = {
  backend: [JAVA, FIREBASE],
  web: [],
  desktop: [],
  extension: [],
};

/**
 * The machine tools one target needs. A custom backend runs its own server
 * with no emulator and no Firebase deploy, and a type with no list (mobile,
 * custom) needs nothing npm does not bring.
 *
 * @param {{ type: string, projectType?: string }} target - A target entry
 * @returns {Array<object>} Its MACHINE_TOOLS entries
 */
function machineToolsFor(target) {
  if (target.type === 'backend' && backendProjectType(target) === 'custom') return [];
  return MACHINE_TOOLS[target.type] || [];
}

/**
 * Why a tool does not count: the probe RUNS it, a throw is a missing tool, one that prints a
 * version below its row's `minimum` is too old, and one that prints none may be.
 *
 * @param {object} tool - A tool row (JAVA, SNAPCRAFT, ...)
 * @param {object} options
 * @param {function} options.execFn - execFileSync, or a test's stand-in
 * @param {object} options.env - The environment the tool is found on
 * @returns {{ found?: string, minimum?: string }|null} Null when it counts, `{}` when it is
 *   missing, both versions when it is too old, `minimum` alone when its own cannot be read
 */
function toolMiss(tool, { execFn, env }) {
  const [file, ...args] = tool.probe;
  let printed;
  try {
    // A Windows .cmd shim (firebase) resolves only through a shell
    printed = execFn(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], shell: process.platform === 'win32', env });
  } catch {
    return {};
  }
  if (!tool.minimum) return null;

  const [found] = String(printed).match(/\d+\.\d+\.\d+/) || [];
  return found && compareVersions(found, tool.minimum) >= 0 ? null : { found, minimum: tool.minimum };
}

/**
 * The row a missing tool is reported in, its install line picked for the host.
 *
 * @param {object} tool - A tool row
 * @param {{ name: string, type: string }} target - The target that needs it
 * @param {string} platform - Host platform
 * @param {object} miss - toolMiss's, which adds `found` and `minimum` as it has them
 * @returns {{ target: string, type: string, name: string, why: string, install: string, found?: string, minimum?: string }}
 */
function missRow(tool, target, platform, miss) {
  return { target: target.name, type: target.type, name: tool.name, why: tool.why, install: tool.install[platform] || tool.install.linux, ...miss };
}

/**
 * The tools an enabled set of targets is missing: one row per missing tool per
 * target. Each tool is probed once per call, and only when a target needs it.
 *
 * @param {Array<{ name: string, type: string, projectType?: string }>} targets - The enabled targets
 * @param {object} [options]
 * @param {string} [options.platform] - Host platform, which picks the install line (test seam)
 * @param {function} [options.execFn] - execFileSync; a throw is a missing tool (test seam)
 * @param {object} [options.env] - The environment each tool is found on (default: process.env)
 * @returns {Array<object>} missRow's rows
 */
function missingMachineTools(targets, { platform = process.platform, execFn = execFileSync, env = process.env } = {}) {
  const misses = new Map();
  const missOf = (tool) => {
    if (!misses.has(tool.name)) misses.set(tool.name, toolMiss(tool, { execFn, env }));
    return misses.get(tool.name);
  };

  return targets.flatMap((target) => machineToolsFor(target)
    .filter((tool) => missOf(tool) !== null)
    .map((tool) => missRow(tool, target, platform, missOf(tool))));
}

/**
 * One tool a single step needs (no target list carries it), probed now.
 *
 * @param {object} tool - A tool row (SNAPCRAFT)
 * @param {{ name: string, type: string }} target - The target the step serves
 * @param {object} [options] - `platform`, `execFn` and `env`, as missingMachineTools
 * @returns {object|null} The missingMachineTools-shaped row, or null when it runs
 */
function missingTool(tool, target, { platform = process.platform, execFn = execFileSync, env = process.env } = {}) {
  const miss = toolMiss(tool, { execFn, env });

  return miss && missRow(tool, target, platform, miss);
}

/**
 * The one line a miss is named in.
 *
 * @param {{ target: string, name: string, why: string, install: string, found?: string, minimum?: string }} miss - A missingMachineTools row
 * @returns {string}
 */
function machineToolLine(miss) {
  if (miss.minimum) {
    const wrong = miss.found ? `${miss.found} is too old` : 'names no version omega can read';
    return `${miss.name} ${wrong} (the ${miss.target} target needs ${miss.minimum} or newer: ${miss.why}). Install with: ${miss.install}`;
  }

  return `${miss.name} is not installed (the ${miss.target} target needs it: ${miss.why}). Install with: ${miss.install}`;
}

module.exports = { MACHINE_TOOLS, SNAPCRAFT, machineToolsFor, missingMachineTools, missingTool, machineToolLine };
