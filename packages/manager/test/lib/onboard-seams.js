/**
 * The seams the onboard wizard's tests drive it through. Require this BEFORE
 * the onboard source, so every binding it takes from child_process is the seam's.
 *
 * - The process seam: an `npm install` and any `dev` verb never really run;
 *   each is recorded and answers success. Every other child runs for real.
 * - The fake `gh` (fake-gh.js) first on PATH, signed out until a test says
 *   otherwise, so no test ever reaches the real GitHub.
 * - The fixture folders, console capture, and the prompt drivers.
 */
const childProcess = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const util = require('node:util');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { setTimeout: delay } = require('node:timers/promises');
const JSON5 = require('json5');
const { after, mkTmp, captureConsole } = require('@omega.js/devkit/test');

const { createMachine } = require('./fake-claude.js');
const { activate: activateGh } = require('./fake-gh.js');

// ─── The process seam ────────────────────────────────────────────────────────

/** Every intercepted child: `{ kind: 'install'|'dev', argv, cwd, packageJson }`. */
const calls = [];

const isNpm = (word) => /(^|\/)npm(-cli\.js)?$/.test(word);

/** The words a call runs, shell strings split, so `sh -c "npm install"` reads the same. */
function words(command, args) {
  const raw = Array.isArray(args) ? [command, ...args] : [command];
  return raw.flatMap((word) => String(word).split(/\s+/)).filter(Boolean);
}

function classify(argv) {
  if (argv.some(isNpm)) {
    if (argv.some((word) => ['install', 'i', 'ci'].includes(word))) return 'install';
    return argv.includes('start') || argv.includes('dev') ? 'dev' : null;
  }
  if (path.basename(argv[0]) === 'git') return null;
  return argv.includes('dev') ? 'dev' : null;
}

function record(kind, argv, options) {
  const cwd = (options && options.cwd) || process.cwd();
  const manifest = path.join(cwd, 'package.json');
  const packageJson = fs.existsSync(manifest) ? fs.readFileSync(manifest, 'utf8') : null;
  calls.push({ kind, argv, cwd, packageJson });
}

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.pid = 0;
  child.exitCode = null;
  child.kill = () => true;
  setImmediate(() => {
    child.stdout.end();
    child.stderr.end();
    child.exitCode = 0;
    child.emit('spawn');
    child.emit('exit', 0, null);
    child.emit('close', 0, null);
  });
  return child;
}

const emptyOutput = (options) => ((options && options.encoding && options.encoding !== 'buffer') ? '' : Buffer.alloc(0));

const FAKES = {
  spawn: () => fakeChild(),
  fork: () => fakeChild(),
  spawnSync: (options) => {
    const out = emptyOutput(options);
    return { pid: 0, status: 0, signal: null, stdout: out, stderr: out, output: [null, out, out] };
  },
  execFileSync: (options) => emptyOutput(options),
  execSync: (options) => emptyOutput(options),
  execFile: (options, callback) => {
    if (callback) setImmediate(() => callback(null, '', ''));
    return fakeChild();
  },
  exec: (options, callback) => {
    if (callback) setImmediate(() => callback(null, '', ''));
    return fakeChild();
  },
};

for (const [name, fake] of Object.entries(FAKES)) {
  const real = childProcess[name];
  const seam = function seam(command, ...rest) {
    const args = rest.find(Array.isArray);
    const options = rest.find((arg) => arg && typeof arg === 'object' && !Array.isArray(arg));
    const argv = words(command, args);
    const kind = classify(argv);
    if (!kind) return real.call(this, command, ...rest);
    record(kind, argv, options);
    return fake(options, rest.find((arg) => typeof arg === 'function'));
  };
  if (real[util.promisify.custom]) {
    seam[util.promisify.custom] = (command, ...rest) => {
      const argv = words(command, rest.find(Array.isArray));
      const kind = classify(argv);
      if (!kind) return real[util.promisify.custom](command, ...rest);
      record(kind, argv, rest.find((arg) => arg && typeof arg === 'object' && !Array.isArray(arg)));
      return Promise.resolve({ stdout: '', stderr: '' });
    };
  }
  childProcess[name] = seam;
}

// A run that falls into the manage handoff inherits this env: no machine credential
// rides along, and every CLI's config home sits under a fresh throwaway root.
const { scrubCredentialEnv } = require('@omega.js/devkit/test/credential-scrub');
const { replaceEnv } = require('@omega.js/devkit/test/replace-env');
const scrubbed = scrubCredentialEnv(process.env, mkTmp('omega-onboard-homes-'));
replaceEnv(scrubbed);

// ─── The fake gh ─────────────────────────────────────────────────────────────

// Kept for the whole process, like the env above: a hook here would start a test run in any plain node load
const { useGh, withoutGh, ghCalls } = activateGh();

// ─── Fixtures ────────────────────────────────────────────────────────────────

/** A fresh folder named `name` inside its own temp parent, its real path. */
function folder(name) {
  const dir = path.join(mkTmp('omega-onboard-'), name);
  fs.mkdirSync(dir);
  return dir;
}

/** The env vars that point git at an empty global config (and no system one), so no machine's user name leaks in; for `withEnv`. */
function emptyGitConfig() {
  const empty = path.join(mkTmp('omega-gitconfig-'), 'config');
  fs.writeFileSync(empty, '');
  return { GIT_CONFIG_GLOBAL: empty, GIT_CONFIG_NOSYSTEM: '1' };
}

const readConfig = (root) => JSON5.parse(fs.readFileSync(path.join(root, 'config', 'omega.json5'), 'utf8'));

/** Point this suite at a fake `claude` that already has the plugin, so no run meets the install offer. */
function pluginInstalled() {
  const version = require('../../package.json').version;
  after(createMachine({
    marketplaces: { omega: { source: 'github', repo: 'Omega-JS-Stack/omega' } },
    installed: { 'omega@omega': version },
    published: version,
  }).activate());
}

// ─── Output and prompts ──────────────────────────────────────────────────────

/** Every console method a wizard run prints through. */
const CONSOLE_METHODS = ['log', 'info', 'warn', 'error'];

/** Run onboard with the case <t>'s console captured; resolves `{ report, output }`. */
async function quietly(t, run) {
  const lines = captureConsole(t, CONSOLE_METHODS);
  const report = await run();
  return { report, output: lines.join('\n') };
}

// The questions a run with every identity flag still asks, each answered with Enter
const ENTER_THE_REST = {
  'Company brand id': '\r',
  'Brand description': '\r',
  'Brand tagline': '\r',
  'Keep this account list?': '\r',
};

/**
 * Answer every prompt a run may ask, whenever it shows, in any order. A value is
 * the keys to type, or an async step that types them itself. Resolves once the
 * wizard does.
 */
async function driveWizard(tty, run, answers) {
  const asked = [];
  let settled = false;
  run.then(() => { settled = true; }, () => { settled = true; });
  const start = Date.now();
  while (!settled) {
    if (Date.now() - start > 15000) throw new Error(`the wizard stalled on an unanswered prompt; answered: ${asked.join(', ')}`);
    for (const [match, keys] of Object.entries(answers)) {
      if (asked.includes(match) || !tty.streams.getRendered().includes(match)) continue;
      asked.push(match);
      await (typeof keys === 'function' ? keys() : tty.answer(match, keys, 0));
    }
    await delay(10);
  }
  return { report: await run, asked };
}

/** Press Enter at every question until the run ends. */
async function pressEnterThrough(tty, run) {
  let settled = false;
  run.then(() => { settled = true; }, () => { settled = true; });
  const start = Date.now();
  while (!settled) {
    if (Date.now() - start > 15000) throw new Error('the wizard never finished on Enter alone');
    await tty.answer('', '\r', 0);
    await delay(40);
  }
  return run;
}

module.exports = {
  calls,
  useGh,
  withoutGh,
  ghCalls,
  folder,
  emptyGitConfig,
  readConfig,
  pluginInstalled,
  CONSOLE_METHODS,
  quietly,
  driveWizard,
  pressEnterThrough,
  ENTER_THE_REST,
};
