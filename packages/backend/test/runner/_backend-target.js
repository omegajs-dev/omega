/**
 * The one scratch backend target a runner suite runs the real `omega test` in:
 * the bundled fixture project's brand and catalog on a demo project of its own,
 * fake admin keys, optional emulator port pins, and @omega.js/backend with its
 * firebase peers linked in as a brand installs them. Beside it, the verb started
 * in the target as its own process group.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const JSON5 = require('json5');
const { stripVTControlCharacters } = require('node:util');
const { start, mkTmp, writeTree, LANE_ENV } = require('@omega.js/backend/test');
const { resolvePorts, portsToEnv, CLASSIC_PORTS } = require('@omega.js/backend/config');
const { emulatorHostsEnv } = require('../../dist/cli/utils/emulator-hosts.js');

// The backend package, the monorepo it sits in, the fixture project whose brand a target takes, and the verb's CLI file.
const BACKEND = path.resolve(__dirname, '..', '..');
const REPO_ROOT = path.resolve(BACKEND, '..', '..');
const FIXTURE = path.join(BACKEND, 'src', 'test', 'fixtures', 'firebase-project');
const CLI_RUN = path.join(BACKEND, 'dist', 'cli', 'run.js');

// The emulators a config `ports` section pins.
const EMULATORS = ['auth', 'functions', 'firestore', 'database', 'hosting', 'storage', 'pubsub', 'ui'];

// What a verb child must not inherit: a runner's context, a CI flag, a run mode, a brand walk's channels, an outer run's emulator.
const DROPPED_ENV = [
  'CI', 'GITHUB_ACTIONS', 'ENVIRONMENT', 'OMEGA_ENVIRONMENT', 'TEST_EXTENDED_MODE', LANE_ENV, 'WORKKIT_TEST_NO_MATCH',
  ...Object.keys(emulatorHostsEnv({})), 'GCLOUD_PROJECT', 'GOOGLE_CLOUD_PROJECT', 'FIREBASE_CONFIG',
];
const DROPPED_PREFIXES = ['NODE_TEST', 'OMEGA_TEST'];

// An OMEGA_<NAME>_PORT var, the block a boot publishes into its process.
const PORT_VAR = /^OMEGA_[A-Z0-9]+_PORT$/;

// A target suite that leaves `suite-ran.txt` at the target root when it runs.
const MARK_SUITE = `const fs = require('node:fs');
const path = require('node:path');
const { test } = require('@omega.js/backend/test');

test('the suite ran', () => {
  fs.writeFileSync(path.join(__dirname, '..', 'suite-ran.txt'), 'ran');
});
`;

/**
 * The fixture's config, as a scratch target of `projectId` declares it.
 * @param {string} projectId - The target's own demo project
 * @param {object} backend - Its `targets.backend` entry
 * @returns {string}
 */
function targetConfig(projectId, backend, ports) {
  const config = JSON5.parse(fs.readFileSync(path.join(FIXTURE, 'config', 'omega.json5'), 'utf8'));
  config.brand.id = 'runner-fixture';
  config.cloud.config = { ...config.cloud.config, projectId, authDomain: `${projectId}.firebaseapp.com`, storageBucket: `${projectId}.appspot.com` };
  config.targets = { backend };
  if (ports !== null) config.ports = ports;
  return JSON.stringify(config, null, 2);
}

/**
 * Emulator port pins nothing holds, wanted from a random base under every OS's
 * ephemeral range, so no outgoing connection takes one before the boot.
 * @returns {Promise<object>} Emulator name to port
 */
async function freePins() {
  const base = 20000 + crypto.randomInt(0, 1200) * 10;
  const { ports } = await resolvePorts({ wanted: Object.fromEntries(EMULATORS.map((name, at) => [name, base + at])) });
  return ports;
}

/**
 * A fresh scratch backend target holding `files`: a firebase one by default,
 * else a custom-server one, which boots no emulator.
 * @param {object} [files] - More `{ relativePath: content }` files of the target
 * @param {{custom?: boolean, ports?: object|null}} [options] - Whether the target is a custom-server backend, and its config's emulator port pins
 * @returns {string} The target's folder
 */
function backendTarget(files = {}, { custom = false, ports = null } = {}) {
  const projectId = `demo-runner-${crypto.randomBytes(4).toString('hex')}`;
  const fixture = (name) => fs.readFileSync(path.join(FIXTURE, name), 'utf8');
  const { peerDependencies } = require(path.join(BACKEND, 'package.json'));
  const firebaseFiles = custom ? {} : {
    'firebase.json': fixture('firebase.json'),
    '.firebaserc': JSON.stringify({ projects: { default: projectId } }),
    'database.rules.json': fixture('database.rules.json'),
    'firestore.indexes.json': fixture('firestore.indexes.json'),
    'storage.rules': fixture('storage.rules'),
  };
  const dir = writeTree({
    ...firebaseFiles,
    'config/omega.json5': targetConfig(projectId, custom ? { type: 'backend', projectType: 'custom' } : { type: 'backend' }, ports),
    'package.json': JSON.stringify({ name: 'runner-fixture-backend', private: true, dependencies: { '@omega.js/backend': '*', ...peerDependencies } }),
    '.env': `OMEGA_ADMIN_KEY="runner-admin-key"\nOMEGA_WEBHOOK_KEY="runner-webhook-key"\nOMEGA_NAMESPACE="${crypto.randomUUID()}"\nUNSUBSCRIBE_HMAC_KEY="runner-hmac-key"\n`,
    'src/index.js': fixture(path.join('src', 'index.js')),
    ...files,
  }, 'omega-backend-target-');
  const links = {
    '@omega.js/backend': BACKEND,
    'firebase-admin': path.join(REPO_ROOT, 'node_modules', 'firebase-admin'),
    'firebase-functions': path.join(REPO_ROOT, 'node_modules', 'firebase-functions'),
  };
  for (const [name, target] of Object.entries(links)) {
    fs.mkdirSync(path.dirname(path.join(dir, 'node_modules', name)), { recursive: true });
    fs.symlinkSync(target, path.join(dir, 'node_modules', name), 'dir');
  }
  return dir;
}

/**
 * This process's env for a verb child, without DROPPED_ENV, the runner and test
 * prefixes and any emulator port, on a scratch machine home and the dist as
 * built, plus `extra`.
 * @param {object} [extra] - Vars set over the rest
 * @returns {object}
 */
function childEnv(extra = {}) {
  const kept = Object.entries(process.env).filter(([key]) => !DROPPED_ENV.includes(key)
    && !DROPPED_PREFIXES.some((prefix) => key.startsWith(prefix))
    && !PORT_VAR.test(key));
  return { ...Object.fromEntries(kept), OMEGA_HOME: mkTmp('omega-runner-home-'), OMEGA_SKIP_FRESHNESS: '1', ...extra };
}

/**
 * Every OMEGA_<NAME>_PORT a boot of `ports` can publish, and each this process already carries, at its value
 * now: `withEnv` over it puts this process's own ports back after an in-process boot.
 * @param {object} [ports] - The project's declared ports, over the classic ones.
 * @returns {object} The vars, an absent one as undefined.
 */
function portEnvNow(ports = {}) {
  const keys = new Set([
    ...Object.keys(portsToEnv({ ...CLASSIC_PORTS, ...ports })),
    ...Object.keys(process.env).filter((key) => PORT_VAR.test(key)),
  ]);
  return Object.fromEntries([...keys].map((key) => [key, process.env[key]]));
}

/**
 * Start `omega test <args>` in `dir`, leading its own process group, so a
 * deadline ends the verb and all it started.
 * @param {string} dir - The target
 * @param {string[]} args - The verb's arguments after `test`
 * @param {{env?: object, deadline: number, cli?: string}} options - Vars over childEnv's, the run's deadline, and the CLI file run (this package's own by default)
 * @returns {object} The kit's started child
 */
function startVerb(dir, args, { env = {}, deadline, cli = CLI_RUN }) {
  return start(process.execPath, [cli, 'test', ...args], { cwd: dir, env: childEnv(env), detached: true, deadline });
}

/**
 * Run `omega test <args>` in `dir` to its end.
 * @param {string} dir - The target
 * @param {string[]} args - The verb's arguments after `test`
 * @param {{env?: object, deadline: number, cli?: string}} options - Vars over childEnv's, the run's deadline, and the CLI file run
 * @returns {Promise<{status: number|null, pid: number, output: string, timedOut: boolean}>}
 */
async function runVerb(dir, args, options) {
  const verb = startVerb(dir, args, options);
  const { status, timedOut } = await verb.done;
  return { status, pid: verb.pid, output: stripVTControlCharacters(verb.output()), timedOut };
}

module.exports = { backendTarget, freePins, startVerb, runVerb, childEnv, portEnvNow, MARK_SUITE };
