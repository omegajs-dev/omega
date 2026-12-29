/**
 * A stop signal sent to a brand root's `omega update` or `omega deploy` alone,
 * as a supervisor sends it: the real CLI in a process of its own, over targets
 * whose programs are stand-ins. Only the manage cycle a deploy runs first stands
 * down, and npm is set to a registry on this machine. The program starts a child
 * in a process group of its own, which no signal to the program's group reaches.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, start, alive, pidIn, writeTree, verbEnv, SPAWN_TIMEOUT } = require('@omega.js/devkit/test');
const { startRegistry } = require('@omega.js/devkit/test/loopback-registry');
const { NPM_STAND_IN } = require('@omega.js/devkit/test/recorded-tools');

// The started verb inherits it: no real `claude` or `gh`, and no real ~/.omega
require('../lib/machine-floor.js');

const MANAGER = path.resolve(__dirname, '..', '..');

// The manager's CLI, the manage cycle stood down.
const CLI = `const { stubModule } = require(${JSON.stringify(require.resolve('@omega.js/devkit/test'))});
stubModule(${JSON.stringify(path.join(MANAGER, 'src', 'manage.js'))}, { runManage: async () => ({ hasErrors: false, results: {}, brand: {} }) });
require(${JSON.stringify(require.resolve('@omega.js/devkit/omega-bin'))}).exitWith(require(${JSON.stringify(path.join(MANAGER, 'src', 'cli-run.js'))}).run());
`;

// What the verb starts: it never ends by itself, and names its pid and its child's.
const PROGRAM = `const fs = require('node:fs');
const at = (name) => require('node:path').join(process.env.BRAND_ROOT, name);
const child = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
setInterval(() => {}, 1000);
fs.writeFileSync(at('child.pid'), String(child.pid));
fs.writeFileSync(at('program.pid'), String(process.pid));
`;

// What the verb would start after it.
const NEXT = "require('node:fs').writeFileSync(require('node:path').join(process.env.BRAND_ROOT, 'next-step'), '');\n";

/** The files of a framework target, its framework's bin and its own deploy script both running `source`. */
const frameworkTarget = (type, source) => ({
  [`targets/${type}/package.json`]: JSON.stringify({ name: type, private: true, dependencies: { [`@omega.js/${type}`]: '*' }, scripts: { deploy: 'node program.js' } }),
  [`targets/${type}/program.js`]: source,
  [`node_modules/@omega.js/${type}/package.json`]: JSON.stringify({ name: `@omega.js/${type}`, version: '0.0.0', bin: { omega: './bin.js' } }),
  [`node_modules/@omega.js/${type}/bin.js`]: source,
  [`node_modules/@omega.js/${type}/ensure-target.js`]: 'exports.ensureTarget = async () => ({ written: [], merged: [], changed: [] });\n',
  ...(type === 'web' && { [`node_modules/@omega.js/${type}/deploy.js`]: 'exports.refuseSharedAddresses = () => {};\n' }),
});

// Per verb its brand, the targets in the order it runs them.
const VERBS = {
  update: {
    argv: ['update'],
    targets: ['backend', 'web'],
    files: { ...frameworkTarget('backend', PROGRAM), ...frameworkTarget('web', NEXT) },
  },
  // The root's own pin moves last, through an install this process runs itself
  'update, in the install of its own pin': {
    argv: ['update'],
    targets: ['web'],
    pins: { '@omega.js/manager': '0.1.0' },
    files: { ...frameworkTarget('web', ''), 'bin/npu': NPM_STAND_IN, 'bin/npm': NPM_STAND_IN, 'bin/install.js': PROGRAM },
  },
  deploy: {
    argv: ['deploy', '--direct'],
    targets: ['backend', 'web'],
    files: { ...frameworkTarget('backend', PROGRAM), ...frameworkTarget('web', NEXT) },
  },
  'deploy, once its first backend is live': {
    argv: ['deploy', '--direct'],
    targets: ['backend', 'web'],
    files: {
      ...frameworkTarget('backend', `require(${JSON.stringify(require.resolve('@omega.js/devkit/deploy-record'))}).recordDeploy({ dir: process.cwd(), target: 'backend' });\n`),
      ...frameworkTarget('web', PROGRAM),
    },
    // What the rest of the run would have done
    left: 'npx omega manage --service=account',
  },
};

/**
 * Start a brand root's verb and wait until its program is up.
 * @param {object} t - The case; its end ends whatever of the run is left
 * @param {string} verb - A key of VERBS
 * @returns {Promise<{at: function(string): string, run: object, pids: number[]}>} A path in the brand, the started verb, and the pids of the program and its child
 */
async function startVerb(t, verb) {
  const { argv, targets, files, pins = {} } = VERBS[verb];
  const root = writeTree({
    'package.json': JSON.stringify({ name: 'stop-brand', private: true, workspaces: ['targets/*'], devDependencies: pins }),
    'config/omega.json5': JSON.stringify({
      brand: { id: 'stop-brand', name: 'Stop Brand', url: 'https://stop-brand.test' },
      targets: Object.fromEntries(targets.map((type) => [type, { type }])),
    }),
    'cli.js': CLI,
    'user.npmrc': '',
    ...files,
  }, 'omega-verb-stop-');
  const at = (name) => path.join(root, name);
  Object.keys(files).filter((file) => file.startsWith('bin/')).forEach((file) => fs.chmodSync(at(file), 0o755));
  // A newer manager than the pin, for the case whose install moves it
  const registry = await startRegistry({ '@omega.js/manager': { latest: '0.2.0', versions: ['0.1.0', '0.2.0'] } });
  t.after(registry.close);
  const env = verbEnv({
    npm_config_registry: registry.env.npm_config_registry,
    npm_config_userconfig: at('user.npmrc'),
    OMEGA_SKIP_FRESHNESS: '1',
    BRAND_ROOT: root,
    PATH: `${at('bin')}${path.delimiter}${process.env.PATH}`,
  });
  const run = start(process.execPath, ['cli.js', ...argv], { cwd: root, env, detached: true, timeout: SPAWN_TIMEOUT * 2 });
  const pids = () => ['program.pid', 'child.pid'].map((name) => pidIn(at(name)));
  t.after(async () => {
    pids().filter((pid) => pid > 0 && alive(pid)).forEach((pid) => process.kill(pid, 'SIGKILL'));
    await run.end('SIGKILL');
  });
  await t.waitFor(() => assert.ok(pids().every((pid) => pid > 0), run.output()), { timeout: SPAWN_TIMEOUT, interval: 50 });
  return { at, run, pids: pids() };
}

describe('a brand-root verb asked to stop', { skip: process.platform === 'win32' && 'no signal reaches a process on Windows' }, () => {
  for (const [verb, { left }] of Object.entries(VERBS)) {
    test(`omega ${verb}: a SIGTERM to it alone answers 143 with nothing it started still running, and starts nothing more${left ? `, naming ${left}` : ''}`, { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
      const { at, run, pids } = await startVerb(t, verb);

      run.child.kill('SIGTERM');
      const { status } = await run.done;

      assert.strictEqual(status, 143, run.output());
      assert.deepStrictEqual(pids.filter(alive), [], 'gone by the time the verb exits');
      assert.strictEqual(fs.existsSync(at('next-step')), false, 'nothing was started after the stop');
      if (left) assert.ok(run.output().includes(left), run.output());
    });
  }
});
