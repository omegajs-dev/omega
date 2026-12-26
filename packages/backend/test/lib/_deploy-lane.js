/**
 * A backend target to deploy, and the deploy run on it as on a laptop, over stand-in
 * cloud tools that note how they were run and a registry on this machine for the real
 * npm that locks an upload, so nothing leaves this machine.
 * `_`-prefixed: a helper, never a suite.
 */
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { mkTmp, ownEnv, captureConsole } = require('@omega.js/backend/test');
const { FIREBASE_VERSION, firebaseScript } = require('./_firebase-stand-in.js');
const frameworkPackage = require('../../package.json');
const DeployCommand = require('../../dist/cli/commands/deploy.js');
const attachLogFile = require('../../dist/vendor/devkit/attach-log-file.js');
const { CI_FLAGS } = require('../../dist/vendor/devkit/ci.js');
const { startRegistry, npmEnv, writeLock } = require('../../dist/vendor/devkit/test/loopback-registry.js');
const { recordTools, plainNpmPath } = require('../../dist/vendor/devkit/test/recorded-tools.js');
const { SERVICE_ACCOUNT_REL } = require('../../dist/vendor/devkit/service-account.js');

// A project no deploy reaches: a demo id is the emulator's own
const PROJECT = 'demo-fixture';

// Each framework peer to the lowest version its range takes, the one `lockBrand` locks
const LOCKED_PEERS = Object.fromEntries(Object.entries(frameworkPackage.peerDependencies).map(([name, range]) => [name, range.replace('^', '')]));

// The Admin account's key as the target holds it, with no key in it
const SERVICE_ACCOUNT = JSON.stringify({ type: 'service_account', project_id: PROJECT, client_email: `firebase-adminsdk-fixture@${PROJECT}.iam.gserviceaccount.com` });

/**
 * What `firebase functions:list --json` answers for a project.
 * @param {Object<string, string>} [functions] - Each deployed function's name to its platform, `gcfv1` or `gcfv2`
 * @returns {{ stdout: string }} The stand-in's answer
 */
function listing(functions = {}) {
  const result = Object.entries(functions).map(([id, platform]) => ({ id, project: PROJECT, region: 'us-central1', entryPoint: id, platform, runtime: 'nodejs22' }));

  return { stdout: JSON.stringify({ status: 'success', result }) };
}

/**
 * The cloud tools a deploy starts, as stand-ins that note how they were run.
 * @param {object} [list] - What `firebase functions:list` answers (a project with no functions by default)
 * @param {object} [tools] - More tools to stand in for, as `recordTools` takes them
 * @returns {{ PATH: string, ran: function(): string[] }} The PATH that finds them first and has no npu and no Socket
 *   Firewall, so the lock of an upload is npm's own work, and each command run so far
 */
function cloudTools(list = listing(), tools = {}) {
  const { env: { PATH }, ran } = recordTools({
    firebase: { '--version': { stdout: FIREBASE_VERSION }, 'functions:list': list }, gcloud: {}, gh: {}, ...tools,
  }, { behind: plainNpmPath() });

  return { PATH, ran };
}

/**
 * A `firebase` whose deploy does what a case needs: it answers a project with no functions, and runs
 * `upload` as its `deploy`.
 * @param {string} upload - Shell lines, run in the target
 * @returns {string} The folder to put first on a PATH
 */
function firebaseUploading(upload) {
  const bin = mkTmp('omega-deploy-firebase-');
  const script = firebaseScript(`[ "$1" = "functions:list" ] && echo '${listing().stdout}'\n[ "$1" = "deploy" ] || exit 0\n${upload}\n`);
  fs.writeFileSync(path.join(bin, 'firebase'), script, { mode: 0o755 });

  return bin;
}

/**
 * A registry on this machine with what a fixture target depends on, up until the case ends: each framework
 * peer at LOCKED_PEERS and at one newer release its range takes, and the framework itself.
 * @param {object} t - The case
 * @returns {Promise<object>} What `startRegistry` answers
 */
async function targetRegistry(t) {
  const held = (name, ...versions) => [name, { latest: versions.at(-1), versions, tarball: Buffer.from(name) }];
  const peers = Object.entries(LOCKED_PEERS).map(([name, version]) => held(name, version, `${version.split('.')[0]}.999.0`));
  const registry = await startRegistry(Object.fromEntries([held(frameworkPackage.name, '1.0.0'), ...peers]));
  t.after(registry.close);

  return registry;
}

/** The settings of an npm that reads <registry> alone, to set over a case's own env. */
function npmSettings(registry) {
  return Object.fromEntries(Object.entries(npmEnv(registry)).filter(([name]) => name.startsWith('npm_config_')));
}

/**
 * Lock a brand's target at LOCKED_PEERS, as the install of a brand that uses omega from npm leaves it.
 * @param {object} t - The case
 * @param {string} root - The brand root
 */
async function lockBrand(t, root) {
  writeLock(root, await targetRegistry(t), Object.fromEntries(Object.entries(LOCKED_PEERS).map(([name, version]) => [`node_modules/${name}`, version])));
}

/**
 * A backend target on disk, in a brand that names its GitHub repo.
 *
 * @param {object} [options] - `brandRoot: true` nests the target under a brand;
 *   `version` is that brand root's number, which every target follows.
 *   The target stays at 0.0.0, so a different number here is a DRIFTED brand.
 *   `shared: true` is a brand pointed at a cloud project several brands own
 *   (`cloud.shared`). `refused: true` is a config the check finds two errors in.
 *   `project: true` names PROJECT and holds its Admin account's key, what a deploy
 *   of functions needs. `index` is the target's `src/index.js`.
 * @returns {{ root: string, dir: string }} The staged tree.
 */
function targetDir({ brandRoot, version = '0.0.0', shared, refused, project, index = '// fixture backend entry\n' } = {}) {
  const root = fs.realpathSync(mkTmp('omega-deploy-lane-'));
  const cloud = { ...(shared && { shared: true }), ...(project && { config: { projectId: PROJECT } }) };

  // A brand monorepo puts the config at the BRAND root and the target under
  // targets/; a standalone target carries its own.
  const dir = brandRoot ? path.join(root, 'targets', 'backend') : root;
  jetpack.write(path.join(brandRoot ? root : dir, 'config', 'omega.json5'), JSON.stringify({
    brand: { id: 'fixture', name: 'Fixture Brand', url: 'https://fixture.test' },
    repo: { provider: 'github', owner: 'Fixture-Org' },
    ...(Object.keys(cloud).length ? { cloud } : {}),
    ...(refused ? { theme: { appearance: 'neon' }, marketing: { campaigns: { providers: { sendgrid: false } } } } : {}),
    targets: { backend: { type: 'backend' } },
  }));

  // The brand root's version is the one every target follows: a deploy reads
  // it before either lane, so the fixture carries one like a real brand.
  if (brandRoot) {
    jetpack.write(path.join(root, 'package.json'), JSON.stringify({ name: 'fixture-brand', version, private: true, workspaces: ['targets/*'] }));
  }

  // The peers declared, so the verb's alignment step installs nothing here
  jetpack.write(path.join(dir, 'package.json'), JSON.stringify({ name: 'fixture-backend', version: '0.0.0', dependencies: frameworkPackage.peerDependencies }));
  jetpack.write(path.join(dir, 'src', 'index.js'), index);

  if (project) {
    jetpack.write(path.join(dir, '.firebaserc'), JSON.stringify({ projects: { default: PROJECT } }));
    jetpack.write(path.join(root, brandRoot ? SERVICE_ACCOUNT_REL : 'service-account.json'), SERVICE_ACCOUNT);
  }

  return { root, dir };
}

/**
 * Run the verb, with its console captured and what it ran of the cloud tools in `shell`.
 * @param {object} t - The case
 * @param {string} dir - The target
 * @param {object} argv - The verb's flags
 * @param {{ list?: object, tools?: object, upload?: string }} [options] - `list` and `tools` as `cloudTools` takes
 *   them, and `upload` as `firebaseUploading` does; `shell` then holds no `firebase` command
 * @returns {Promise<{ output: string, shell: string[], exitCode: number|undefined }>} A run that throws rejects with
 *   its own error, which carries `shell` too
 */
async function runDeploy(t, dir, argv, { list, tools, upload } = {}) {
  const settings = npmSettings(await targetRegistry(t));
  const lines = captureConsole(t, ['log', 'warn', 'error']);
  const { PATH, ran } = cloudTools(list, tools);
  const env = {
    ...ownEnv(CI_FLAGS),
    ...settings,
    PATH: upload ? [firebaseUploading(upload), PATH].join(path.delimiter) : PATH,
    // Every target of targetDir() is the brand `fixture`, and a brand list holds a brand in one folder
    OMEGA_HOME: mkTmp('omega-deploy-home-'),
  };
  // The verb pushes a tee onto this process' writers, taken off at the case's end
  t.after(attachLogFile.mark());
  const start = lines.length;

  try {
    const exitCode = await new DeployCommand({ firebaseProjectPath: dir, argv: { _: [], ...argv }, options: {}, env }).execute();
    return { output: lines.slice(start).join('\n'), shell: ran(), exitCode };
  } catch (error) {
    throw Object.assign(error, { shell: ran() });
  }
}

module.exports = { PROJECT, SERVICE_ACCOUNT, LOCKED_PEERS, listing, cloudTools, firebaseUploading, targetRegistry, npmSettings, lockBrand, targetDir, runDeploy };
