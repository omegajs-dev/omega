/**
 * The plugin-delivery matrix on REAL Claude Code, run only under `OMEGA_PLUGIN_E2E=1`. Each row is one headless session (`claude -p`) in a throwaway config folder under `.temp/plugin-lane-e2e/`,
 * never the real ~/.claude. A probe plugin under the real name (`omega@omega`) logs from its SessionStart
 * hook which copy loaded; a row passes when exactly the expected copy did. Offline: a lane-only git config
 * sends the real GitHub source to a local repo standing in for GitHub, and allows the file protocol alone,
 * so a fetch it misses fails instead of going online. Brand settings are the real writer's, and the real
 * install helper runs on both machines: the consumer's has no omega marketplace, the developer's points its
 * own at the fixture monorepo by hand first, and the copy each machine loads never moves, wherever a session opens.
 * Projects sit in the OS temp dir: a session under this repo also reads its .claude/settings.json.
 * A CI run, OMEGA_SKIP_E2E=1 (e2eSkipReason) or no `claude` skips it.
 */
const assert = require('node:assert/strict');
const { describe, test, before, after } = require('@omega.js/devkit/test');
const { e2eSkipReason } = require('@omega.js/devkit/test/e2e-harness');
const { makeTempDir } = require('@omega.js/devkit/temp-dir');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { ensureClaudeSettings } = require('../../packages/manager/src/lib/claude-settings.js');
const { ensureMachinePlugin } = require('../../packages/manager/src/lib/claude-machine.js');

const ROOT = path.join(__dirname, '..', '..');
const LANE = path.join(ROOT, '.temp', 'plugin-lane-e2e');
const LOADS = path.join(LANE, 'loads.log');
const HOMES = path.join(LANE, 'homes');
const GITCONFIG = path.join(LANE, 'gitconfig');
const SESSION_TIMEOUT_MS = 180000;
const PROBE_VERSION = '1.0.0';
const PUB = 'published';
const LOC = 'local';
let FIXTURES = null;

// ─── Helpers ─────────────────────────────────────────────────────────────────

const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
};
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/** Run a command; a non-zero exit throws with its output. */
function must(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed (${result.status}):\n${result.stdout}${result.stderr}${result.error || ''}`);
  }
  return result.stdout;
}

/** A git repo rooted exactly here, so no command or session walks up into the monorepo. */
function gitRepo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  must('git', ['-C', dir, 'init', '-q', '-b', 'main']);
  const top = must('git', ['-C', dir, 'rev-parse', '--show-toplevel']).trim();
  if (fs.realpathSync(top) !== fs.realpathSync(dir)) throw new Error(`git root of ${dir} is ${top}, refusing to commit`);
}

function commit(dir, message) {
  const identity = ['-c', 'user.email=plugin-lane@omega.invalid', '-c', 'user.name=plugin lane', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null'];
  must('git', ['-C', dir, ...identity, 'add', '-A']);
  must('git', ['-C', dir, ...identity, 'commit', '-q', '--no-verify', '-m', message]);
}

/** The env every claude call gets: this lane's config folder and git config, and nothing of an outer session. */
function claudeEnv(home) {
  const env = { ...process.env, CLAUDE_CONFIG_DIR: home, GIT_CONFIG_GLOBAL: GITCONFIG, GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file' };
  for (const key of ['CLAUDE_PROJECT_DIR', 'CLAUDE_PLUGIN_ROOT', 'CLAUDE_ENV_FILE']) delete env[key];
  return env;
}

/** Run a real helper on its own default exec, from `cwd`, handed one lane machine's env. */
async function onMachine(home, cwd, helper) {
  const back = process.cwd();
  process.chdir(cwd);
  try {
    return await helper(claudeEnv(home));
  } finally {
    process.chdir(back);
  }
}

// ─── Fixtures ────────────────────────────────────────────────────────────────

/** A marketplace laid out like this repo: the manifest, and the plugin in agent-plugins/claude. */
function probeMarketplace(dir, { manifest, name, label }) {
  writeJson(path.join(dir, '.claude-plugin', manifest), {
    name,
    owner: { name: 'plugin lane' },
    plugins: [{ name: 'omega', source: './agent-plugins/claude', description: `probe plugin (${label})` }],
  });
  const plugin = path.join(dir, 'agent-plugins', 'claude');
  writeJson(path.join(plugin, '.claude-plugin', 'plugin.json'), { name: 'omega', description: `probe plugin (${label})`, version: PROBE_VERSION });
  writeJson(path.join(plugin, 'hooks', 'hooks.json'), {
    hooks: { SessionStart: [{ hooks: [{ type: 'command', command: `printf '%s\\n' ${label} >> "${LOADS}"` }] }] },
  });
}

/** The published copy: a git repo with one Conventional commit, which every GitHub URL for this repo reaches. */
function publishedRepo() {
  const src = path.join(FIXTURES, 'published-src');
  const bare = path.join(FIXTURES, 'published.git');
  gitRepo(src);
  probeMarketplace(src, { manifest: 'marketplace.json', name: 'omega', label: PUB });
  commit(src, 'chore(fixture): publish the probe plugin');
  must('git', ['init', '-q', '--bare', bare]);
  must('git', ['-C', src, 'push', '-q', bare, 'HEAD:refs/heads/main']);

  const github = ['https://github.com/omegajs-dev/omega.git', 'https://github.com/omegajs-dev/omega', 'git@github.com:omegajs-dev/omega.git', 'ssh://git@github.com/omegajs-dev/omega.git'];
  fs.writeFileSync(GITCONFIG, `[url "${pathToFileURL(bare).href}"]\n${github.map((url) => `\tinsteadOf = ${url}\n`).join('')}`);
}

/** The fixture monorepo: shaped like this one (so a brand links into it), its manifest, this repo's omega keys. */
function monorepo() {
  const dir = path.join(FIXTURES, 'monorepo');
  gitRepo(dir);
  writeJson(path.join(dir, 'package.json'), { name: 'omega', private: true, workspaces: ['packages/*'] });
  writeJson(path.join(dir, 'packages', 'devkit', 'package.json'), { name: '@omega.js/devkit', version: PROBE_VERSION });
  writeJson(path.join(dir, 'packages', 'manager', 'package.json'), { name: '@omega.js/manager', version: PROBE_VERSION });
  probeMarketplace(dir, { manifest: 'marketplace.json', name: 'omega', label: LOC });

  const real = readJson(path.join(ROOT, '.claude', 'settings.json'));
  writeJson(path.join(dir, '.claude', 'settings.json'), {
    ...(real.extraKnownMarketplaces ? { extraKnownMarketplaces: real.extraKnownMarketplaces } : {}),
    enabledPlugins: { 'omega@omega': real.enabledPlugins['omega@omega'] },
  });
  return dir;
}

/** A brand exactly as the settings writer leaves it; a linked one has its manager linked into the fixture monorepo. */
function brand(name, linkedTo) {
  const dir = path.join(FIXTURES, name);
  gitRepo(dir);
  // The manifest onboarding scaffolds: a declared manager is what tells a linked brand from a live one
  writeJson(path.join(dir, 'package.json'), { name, private: true, devDependencies: { '@omega.js/manager': PROBE_VERSION } });
  if (linkedTo) {
    fs.mkdirSync(path.join(dir, 'node_modules', '@omega.js'), { recursive: true });
    fs.symlinkSync(path.join(linkedTo, 'packages', 'manager'), path.join(dir, 'node_modules', '@omega.js', 'manager'));
  }
  ensureClaudeSettings(dir);
  return dir;
}

/** A fresh config folder that trusts every project; `setup` runs on it before the real install helper does. */
async function machine(name, projects, emptyDir, setup = () => {}) {
  const home = path.join(HOMES, name);
  writeJson(path.join(home, '.claude.json'), {
    hasCompletedOnboarding: true,
    projects: Object.fromEntries(projects.map((dir) => [fs.realpathSync(dir), { hasTrustDialogAccepted: true }])),
  });
  setup(home);
  await onMachine(home, emptyDir, (env) => ensureMachinePlugin({ env, familyVersion: PROBE_VERSION }));

  const installed = JSON.parse(must('claude', ['plugin', 'list', '--json'], { cwd: emptyDir, env: claudeEnv(home) }));
  if (!installed.some((entry) => entry.id === 'omega@omega' && entry.scope === 'user' && entry.enabled)) {
    throw new Error(`the machine does not have omega@omega installed and on for the user: ${JSON.stringify(installed)}`);
  }
  return home;
}

/** What an omega developer does once, by hand: point the machine's own omega marketplace at the checkout. */
const pointAtCheckout = (monorepoDir, emptyDir) => (home) => {
  must('claude', ['plugin', 'marketplace', 'add', monorepoDir], { cwd: emptyDir, env: claudeEnv(home) });
  must('claude', ['plugin', 'install', 'omega@omega', '--scope', 'user'], { cwd: emptyDir, env: claudeEnv(home) });
};

// ─── The matrix ──────────────────────────────────────────────────────────────

/** One headless session: which copy (or copies) its SessionStart hook reported, and how claude exited. */
function session(home, dir) {
  fs.writeFileSync(LOADS, '');
  const run = spawnSync('claude', ['-p', 'hi'], { cwd: dir, env: claudeEnv(home), encoding: 'utf8', timeout: SESSION_TIMEOUT_MS });
  const labels = [...new Set(fs.readFileSync(LOADS, 'utf8').split('\n').map((line) => line.trim()).filter(Boolean))];
  const exit = run.error ? `${run.error.code || run.error.message}` : `${run.status ?? run.signal}`;
  return { loaded: labels.length ? labels.sort().join(' + ') : 'nothing', exit };
}

// A consumer machine never runs `omega i local`, so it has no linked brand and no monorepo.
// A developer machine loads its checkout everywhere: no brand moves the machine's omega record.
const ROWS = [
  ['consumer', 'an empty folder', 'empty', PUB],
  ['consumer', 'live brand 1', 'live1', PUB],
  ['consumer', 'live brand 1 again', 'live1', PUB],
  ['consumer', 'live brand 2', 'live2', PUB],
  ['consumer', 'the empty folder again', 'empty', PUB],
  ['developer', 'an empty folder', 'empty', LOC],
  ['developer', 'live brand 1', 'live1', LOC],
  ['developer', 'a linked brand', 'linked', LOC],
  ['developer', 'live brand 1 again', 'live1', LOC],
  ['developer', 'the monorepo', 'mono', LOC],
  ['developer', 'live brand 2', 'live2', LOC],
  ['developer', 'the empty folder again', 'empty', LOC],
];

function table(title, results) {
  console.log(`\n${title}\n`);
  console.log('| # | Session in | Expected | Loaded at session start |');
  console.log('|---|---|---|---|');
  for (const r of results) console.log(`| ${r.row} | ${r.where} | ${r.expected} | ${r.pass ? r.loaded : `**${r.loaded}** (claude exit ${r.exit})`} |`);
}

/** Why the matrix does not run here, or false: it costs real sessions, so a run asks for it. */
function skipReason(env) {
  const e2e = e2eSkipReason(env);
  if (e2e) return e2e;
  if (env.OMEGA_PLUGIN_E2E !== '1') return 'the plugin matrix runs only under OMEGA_PLUGIN_E2E=1';
  if (spawnSync('claude', ['--version'], { encoding: 'utf8' }).status !== 0) {
    return 'claude is not on this machine (install it with `npm install -g @anthropic-ai/claude-code`)';
  }
  return false;
}

// Every row of the matrix reports, so one wrong copy never hides the other eleven.
describe('plugin lane (the plugin-delivery matrix on real Claude Code)', { skip: skipReason(process.env) }, () => {
  const state = { results: [] };

  ROWS.forEach(([machineName, where, dirKey, expected], index) => {
    const row = ROWS.slice(0, index + 1).filter(([name]) => name === machineName).length;
    test(`${machineName} row ${row}, ${where}`, { timeout: SESSION_TIMEOUT_MS + 20000 }, () => {
      const { loaded, exit } = session(state.homes[machineName], state.dirs[dirKey]);
      const pass = loaded === expected;
      state.results.push({ machine: machineName, row, where, expected, loaded, exit, pass });
      assert.strictEqual(loaded, expected, `expected ${expected}, loaded ${loaded}, claude exit ${exit}`);
      console.log(`    loaded ${loaded}`);
    });
  });

  before(async () => {
    fs.mkdirSync(LANE, { recursive: true });

    // Every machine starts from a fresh config folder
    fs.rmSync(HOMES, { recursive: true, force: true });
    FIXTURES = makeTempDir('omega-plugin-lane-').path();
    console.log(`\nPlugin lane on ${spawnSync('claude', ['--version'], { encoding: 'utf8' }).stdout.trim()}, config folders in ${path.relative(ROOT, LANE)}/, projects in ${FIXTURES}`);

    publishedRepo();
    const mono = monorepo();
    const live1 = brand('live-brand-1');
    const live2 = brand('live-brand-2');
    const linked = brand('linked-brand', mono);
    const empty = path.join(FIXTURES, 'empty-folder');
    gitRepo(empty);

    state.dirs = { empty, live1, live2, linked, mono };

    // Both machines meet the real install helper; the developer's omega already points at the checkout.
    const projects = [empty, live1, live2, linked, mono];
    state.homes = {
      consumer: await machine('consumer', projects, empty),
      developer: await machine('developer', projects, empty, pointAtCheckout(mono, empty)),
    };
  });

  after(() => {
    if (!FIXTURES) return;
    const { results } = state;
    table('Consumer machine', results.filter((r) => r.machine === 'consumer'));
    table('Developer machine', results.filter((r) => r.machine === 'developer'));

    if (results.length === ROWS.length && results.every((r) => r.pass)) {
      fs.rmSync(FIXTURES, { recursive: true, force: true });
      return;
    }
    console.log(`\n  the projects are kept for a look: ${FIXTURES}\n`);
  });
});
