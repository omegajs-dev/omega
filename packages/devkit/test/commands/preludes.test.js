/**
 * Unit tests for src/preludes/: the boot prelude list every verb passes
 * through, right after the freshness guard.
 *
 * Three things are under test: the RUNNER (which preludes a verb selects, in what
 * order, and what a prelude that stops the run does), when a redirected `origin` is
 * healed, and what a target says of a newer omega. The heal's git calls and its one
 * network call are injected, except where a REAL CLI boots against a REAL git repo
 * with only the GitHub read stubbed. The newer omega is read through the real boot
 * from a registry on a loopback port.
 */

const assert = require('node:assert/strict');
const {
  describe, test, mkTmp, run, runOk, start, writeTree, verbEnv, describeRun, captureConsole, withOrigin, happensWithin, SPAWN_TIMEOUT,
} = require('@omega.js/devkit/test');
const { startRegistry, NO_REGISTRY } = require('@omega.js/devkit/test/loopback-registry');
const { omegaOut } = require('@omega.js/devkit/test/omega-out');
const { recordTools, INSTALL_TOOLS, NO_RECORDED_TOOLS } = require('@omega.js/devkit/test/recorded-tools');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const JSON5 = require('json5');

const { runPreludes, PRELUDES } = require('../../src/preludes/index.js');
const originHeal = require('../../src/preludes/origin-heal.js');
const { runDeployPrecheck } = require('../../src/deploy-precheck.js');
const { hangingNpu } = require('../lib/_hanging-npu.js');

const RUNNER = require.resolve('../../src/preludes/index.js');
const MONOREPO = path.join(__dirname, '..', '..', '..', '..');
const CLI_ENTRIES = [
  ['@omega.js/web', path.join(MONOREPO, 'packages', 'web', 'src', 'cli-run.js')],
  ['@omega.js/backend', path.join(MONOREPO, 'packages', 'backend', 'src', 'cli', 'run.js')],
  ['@omega.js/desktop', path.join(MONOREPO, 'packages', 'desktop', 'src', 'cli-run.js')],
  ['@omega.js/extension', path.join(MONOREPO, 'packages', 'extension', 'src', 'cli-run.js')],
  ['@omega.js/manager', path.join(MONOREPO, 'packages', 'manager', 'src', 'cli-run.js')],
];

/** A recording prelude: `{ name, verbs, run }` plus the calls it saw. */
function spy(name, verbs, calls) {
  return { name, verbs, run: (context) => calls.push({ name, context }) };
}

// ---- The origin heal: the decision

const CONFIG = { brand: { id: 'acme' }, repo: { provider: 'github', owner: 'Acme-Org' } };
// Where the repo lives NOW (what GitHub answers), and the stale slug a clone
// made before the move still carries.
const CURRENT = 'Acme-Org/acme-omega';
const STALE = 'Old-Org/acme-omega';

/**
 * The prelude's seams: a git that answers a remote url and records every call,
 * and a GitHub read that answers what the case is about (the redirect GitHub
 * follows, recorded with the slug it was asked about).
 * @param {object} input
 * @param {string|Error} [input.origin] - What `git remote get-url origin` answers (an Error throws).
 * @param {object|null|Error} [input.resolved] - What the GitHub read answers.
 * @returns {object} `{ calls, lines, seams }`.
 */
function seams({ origin, resolved }) {
  const calls = [];
  const lines = [];

  return {
    calls,
    lines,
    seams: {
      log: (line) => lines.push(line),
      execFn: (file, args) => {
        calls.push([file, ...args]);
        if (args.includes('get-url')) {
          if (origin instanceof Error) throw origin;
          return origin;
        }
        return '';
      },
      resolveRepo: (owner, name) => {
        calls.push(['resolve', owner, name]);
        if (resolved instanceof Error) throw resolved;
        return resolved;
      },
    },
  };
}

/** A brand root that carries a `.git`, the shape the heal requires. */
function brandRoot() {
  const dir = mkTmp('omega-prelude-heal-');
  jetpack.dir(path.join(dir, '.git'));
  return dir;
}

/**
 * A scratch brand whose git `origin` GitHub redirects elsewhere, and a boot of
 * a real CLI in it with only the GitHub read stubbed.
 * @param {string} [entry] - The CLI file it boots, the manager's when none is named.
 * @returns {{ dir: string, boot: function(string[], object=): object }} `boot(args, env)` runs the CLI with those args, `env` over its own.
 */
function redirectedBrand(entry = path.join(MONOREPO, 'packages', 'manager', 'src', 'cli-run.js')) {
  // The fixture is the sandbox brand's own config, copied into a scratch dir
  // with the `repo` block it does not declare, and git-init'd THERE: the
  // checked-in fixture lives inside this monorepo, so a `.git` and a remote of
  // its own would be a repo inside a repo and a real remote to rewrite.
  const dir = mkTmp('omega-prelude-boot-');
  const config = JSON5.parse(fs.readFileSync(path.join(MONOREPO, 'brands', 'sandbox-brand', 'config', 'omega.json5'), 'utf8'));
  config.repo = { provider: 'github', owner: 'omegajs-dev' };
  jetpack.write(path.join(dir, 'config', 'omega.json5'), `${JSON5.stringify(config, null, 2)}\n`);
  jetpack.write(path.join(dir, 'package.json'), '{ "name": "sandbox-brand", "version": "0.1.0", "private": true }\n');

  withOrigin(dir, 'https://github.com/Old-Org/sandbox-brand-omega.git');

  // The one thing a test cannot have: GitHub following its own 301 and naming
  // where the repo lives now. The stale slug redirects to the transferred one;
  // every other slug, the transferred one included, answers as itself. Patched
  // on the module the prelude calls through.
  const stub = path.join(dir, 'stub-github.js');
  jetpack.write(stub, [
    `const github = require(${JSON.stringify(fs.realpathSync(path.join(__dirname, '..', '..', 'src', 'github-repo.js')))});`,
    "const REDIRECTS = { 'Old-Org/sandbox-brand-omega': 'omegajs-dev/sandbox-brand-omega' };",
    // A read with no bound would hang the boot on a stuck network: the stub refuses it.
    'github.getRepo = (owner, name, options) => {',
    "  if (!options || !(options.timeout > 0)) throw new Error('the boot read must carry a timeout');",
    '  return { full_name: REDIRECTS[`${owner}/${name}`] || `${owner}/${name}` };',
    '};',
  ].join('\n'));

  const boot = (args, env = {}) => run(process.execPath, [entry, ...args], {
    cwd: dir,
    env: {
      ...process.env,
      OMEGA_SKIP_FRESHNESS: '1',       // the sibling boot step, unless a case says otherwise
      OMEGA_HOME: path.join(dir, '.omega-home'),
      NODE_OPTIONS: `--require ${stub}`,
      ...env,
    },
  });

  return { dir, boot };
}

// ---- The newer omega: a verb behind the real boot

const [CLI_BOOT, OMEGA_BIN, UPDATE] = ['cli-boot.js', 'omega-bin.js', 'update.js'].map((file) => path.join(__dirname, '..', '..', 'src', file));
const FRAMEWORKS = CLI_ENTRIES.map(([name]) => name).filter((name) => name !== '@omega.js/manager');

// What the verb below prints, and all a run prints that has nothing to say of omega
const VERB_RAN = 'THE VERB RAN';

// A framework's CLI whose verb goes on until the file `end` is there, then answers 3. The file
// `held` tells that something still held the process two seconds after that.
const cliOf = (packageName) => `const fs = require('node:fs');
const { bootCli } = require(${JSON.stringify(CLI_BOOT)});
const { exitWith } = require(${JSON.stringify(OMEGA_BIN)});
const verb = async () => {
  console.log(${JSON.stringify(VERB_RAN)});
  while (!fs.existsSync('end')) await new Promise((resolve) => { setTimeout(resolve, 20); });
  setTimeout(() => fs.writeFileSync('held', ''), 2000).unref();
  return 3;
};
exitWith(bootCli({ packageName: ${JSON.stringify(packageName)}, booleans: [], multiples: [] }).then(verb));
`;

/**
 * Start a verb in a target that has omega 0.57.0 and wait until it runs. Its npu, sfw and npm are stand-ins.
 * @param {object} t - The case; its end ends a run still going
 * @param {string} packageName - The target's framework
 * @param {string} verb - What was typed after `omega`
 * @param {{ latest?: string, spec?: string, vars?: object }} [world] - The newest omega the registry holds, what the
 *   target's manifest holds of it, and vars over the verb's env, where npm may be set to another registry
 * @returns {Promise<{ dir: string, env: object, asked: string[], said: function(): string[], ended: function(): Promise<object> }>}
 *   The target and the verb's env; the paths the registry was asked for; each line printed so far; and `ended()`, which
 *   lets the verb end and answers its `status` and whether anything `held` it past that
 */
async function startVerb(t, packageName, verb, { latest = '0.58.0', spec, vars = {} } = {}) {
  const dir = writeTree({ 'cli.js': cliOf(packageName) }, 'omega-prelude-release-');
  const { setting, asked } = await omegaOut(t, dir, packageName, { installed: '0.57.0', latest, spec });
  const { env: { PATH } } = recordTools(INSTALL_TOOLS);
  const env = verbEnv({ OMEGA_SKIP_FRESHNESS: '1', PATH, ...setting, ...vars });

  // Never a sync run: the registry it reads is in this process
  const run = start(process.execPath, ['cli.js', verb], { cwd: dir, env });
  t.after(() => run.end('SIGKILL'));
  const said = () => run.output().split('\n').filter(Boolean);
  await t.waitFor(() => assert.ok(said().includes(VERB_RAN), run.output()), { timeout: SPAWN_TIMEOUT });

  const ended = async () => {
    fs.writeFileSync(path.join(dir, 'end'), '');
    const { status } = await run.done;
    return { status, held: fs.existsSync(path.join(dir, 'held')) };
  };
  return { dir, env, asked, said, ended };
}

/** Wait until a run has said more than that its verb ran, then answer that. */
async function saidOfOmega(t, { said }) {
  const more = () => said().filter((line) => line !== VERB_RAN);
  await t.waitFor(() => assert.ok(more().length > 0, 'nothing was said'), { timeout: SPAWN_TIMEOUT });
  return more();
}

/** A server that takes every request and answers none; `hungUp()` counts the callers that gave up on it. */
async function silentServer(t) {
  let [asked, hungUp] = [0, 0];
  const server = http.createServer((request, response) => {
    asked += 1;
    response.on('close', () => { hungUp += 1; });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return { setting: { npm_config_registry: `http://127.0.0.1:${server.address().port}/` }, asked: () => asked, hungUp: () => hungUp };
}

// How long a case looks for a line or a request that must never come
const QUIET = { interval: 20, timeout: 1000 };

describe('preludes', () => {
  // ---- The runner: which preludes a verb selects
  test('`all` runs on every verb, and on a boot with no verb at all', () => {
    const calls = [];
    const list = [spy('everywhere', 'all', calls)];

    assert.deepStrictEqual(runPreludes({ args: ['deploy'], preludes: list }).ran, ['everywhere']);
    assert.deepStrictEqual(runPreludes({ args: ['test'], preludes: list }).ran, ['everywhere']);
    assert.deepStrictEqual(runPreludes({ args: [], preludes: list }).ran, ['everywhere'], 'a bare `omega` boots the same preludes');
    assert.strictEqual(calls.length, 3);
  });

  test('one verb runs on that verb alone', () => {
    const calls = [];
    const list = [spy('deploy-only', 'deploy', calls)];

    assert.deepStrictEqual(runPreludes({ args: ['deploy'], preludes: list }).ran, ['deploy-only']);
    assert.deepStrictEqual(runPreludes({ args: ['build'], preludes: list }).ran, []);
    assert.deepStrictEqual(runPreludes({ args: [], preludes: list }).ran, [], 'a targeted prelude never runs on a verb-less boot');
    assert.strictEqual(calls.length, 1);
  });

  test('a list of verbs runs on each of them and nothing else', () => {
    const calls = [];
    const list = [spy('shipping', ['deploy', 'release'], calls)];

    assert.deepStrictEqual(runPreludes({ args: ['deploy'], preludes: list }).ran, ['shipping']);
    assert.deepStrictEqual(runPreludes({ args: ['release'], preludes: list }).ran, ['shipping']);
    assert.deepStrictEqual(runPreludes({ args: ['dev'], preludes: list }).ran, []);
  });

  test('a flag alias selects its verb, as the dispatcher reads it: --version runs a prelude listing version', () => {
    const calls = [];
    const list = [spy('everywhere', 'all', calls), spy('version-only', 'version', calls)];

    assert.deepStrictEqual(runPreludes({ args: ['--version'], preludes: list }).ran, ['everywhere', 'version-only']);
  });

  test('a verb typed by an alias, or after a flag, runs the prelude that lists it by name', () => {
    const calls = [];
    const list = [spy('onboard-only', 'onboard', calls), spy('build-only', 'build', calls)];

    assert.deepStrictEqual(runPreludes({ args: ['create'], preludes: list }).ran, ['onboard-only']);
    assert.deepStrictEqual(runPreludes({ args: ['--target=web', 'build'], preludes: list }).ran, ['build-only']);
  });

  test('a bare migrate runs no prelude, after a flag too, and migrate --execute runs them', () => {
    const calls = [];
    const list = [spy('everywhere', 'all', calls)];

    assert.deepStrictEqual(runPreludes({ args: ['migrate'], preludes: list }).ran, []);
    assert.deepStrictEqual(runPreludes({ args: ['--target=web', 'migrate'], preludes: list }).ran, []);
    assert.deepStrictEqual(runPreludes({ args: ['migrate', '--execute'], preludes: list }).ran, ['everywhere']);
    assert.strictEqual(calls.length, 1);
  });

  test('the matches run in LIST order, whatever order the verb names them', () => {
    const calls = [];
    const list = [spy('first', 'all', calls), spy('second', ['build'], calls), spy('third', 'all', calls)];

    assert.deepStrictEqual(runPreludes({ args: ['build'], preludes: list }).ran, ['first', 'second', 'third']);
    assert.deepStrictEqual(calls.map((c) => c.name), ['first', 'second', 'third']);
  });

  test('every prelude gets the same context: the verb, the brand root, the target dir, the config, the env object the caller passed', () => {
    const calls = [];
    const config = { brand: { id: 'acme' } };
    const env = { OMEGA_ENVIRONMENT: 'testing' };

    runPreludes({ args: ['build'], brandRoot: '/brands/acme', targetDir: '/brands/acme/targets/web', config, env, preludes: [spy('probe', 'all', calls)] });

    const [{ context }] = calls;
    assert.deepStrictEqual(
      { verb: context.verb, brandRoot: context.brandRoot, targetDir: context.targetDir, config: context.config },
      { verb: 'build', brandRoot: '/brands/acme', targetDir: '/brands/acme/targets/web', config },
    );
    assert.ok(context.env === env, 'the very object, so a key a prelude writes reaches the verb');
  });

  test('the brand root defaults to the one resolved from the target dir', () => {
    const dir = mkTmp('omega-prelude-root-');
    jetpack.write(path.join(dir, 'config', 'omega.json5'), '{ brand: { id: \'acme\' } }\n');
    jetpack.write(path.join(dir, 'package.json'), '{ "name": "acme" }\n');
    const calls = [];

    runPreludes({ args: ['build'], targetDir: dir, preludes: [spy('probe', 'all', calls)] });

    assert.strictEqual(calls[0].context.brandRoot, dir);
  });

  test('a prelude declaring a bogus `verbs` fails loudly, naming itself', () => {
    assert.throws(() => runPreludes({ args: ['build'], preludes: [{ name: 'broken', run: () => {} }] }), { message: /broken/ });
  });

  test('the shipped list is verb-targeted preludes of one shape', () => {
    assert.ok(PRELUDES.length >= 1, 'the list ships at least the origin heal');
    for (const prelude of PRELUDES) {
      assert.strictEqual(typeof prelude.name, 'string');
      assert.strictEqual(typeof prelude.run, 'function');
      assert.ok(prelude.verbs === 'all' || typeof prelude.verbs === 'string' || Array.isArray(prelude.verbs));
    }
    assert.ok(PRELUDES.some((prelude) => prelude.name === originHeal.name), 'the origin heal is wired into the list');
  });

  test('a prelude that stops the run prints one line and exits 1', () => {
    const dir = mkTmp('omega-prelude-stop-');
    const script = path.join(dir, 'boot.js');
    jetpack.write(script, [
      `const { runPreludes } = require(${JSON.stringify(RUNNER)});`,
      'runPreludes({ args: [\'build\'], preludes: [{ name: \'gate\', verbs: \'all\', run: () => { throw new Error(\'the brand config is unreadable\'); } }] });',
      'console.log(\'THE VERB RAN\');',
    ].join('\n'));

    const result = run(process.execPath, [script]);

    assert.strictEqual(result.status, 1, 'the boot exits 1');
    assert.doesNotMatch(result.stdout, /THE VERB RAN/, 'the verb never runs');
    assert.match(result.stderr, /the brand config is unreadable/);
    assert.strictEqual(result.stderr.trim().split('\n').length, 1, 'one line of why, no stack');
  });

  // ---- Parity: the same boot, in the same order, in all five CLI entries
  for (const [name, entry] of CLI_ENTRIES) {
    test(`${name}'s CLI builds its own stale link first, then runs the preludes`, () => {
      const { dir, boot } = redirectedBrand(entry);
      const origin = () => runOk('git', ['-C', dir, 'remote', 'get-url', 'origin']).trim();
      // The brand's linked checkout has no dist, and its build notes the origin as it finds it
      const checkout = writeTree({
        'package.json': JSON.stringify({ name, version: '0.0.0', scripts: { prepare: 'node build.js' } }),
        'src/index.js': 'module.exports = 1;\n',
        'build.js': [
          "const fs = require('node:fs');",
          `const origin = require('node:child_process').execFileSync('git', ['-C', ${JSON.stringify(dir)}, 'remote', 'get-url', 'origin'], { encoding: 'utf8' });`,
          "fs.appendFileSync('origins.txt', origin);",
          "fs.cpSync('src', 'dist', { recursive: true });",
        ].join('\n'),
      }, 'omega-prelude-checkout-');
      fs.mkdirSync(path.join(dir, 'node_modules', '@omega.js'), { recursive: true });
      fs.symlinkSync(checkout, path.join(dir, 'node_modules', name), 'dir');

      const result = boot(['version'], { OMEGA_SKIP_FRESHNESS: undefined });

      assert.strictEqual(result.status, 0, describeRun(result));
      assert.strictEqual(fs.readFileSync(path.join(checkout, 'origins.txt'), 'utf8'), 'https://github.com/Old-Org/sandbox-brand-omega.git\n', 'one build, before any prelude');
      assert.strictEqual(origin(), 'https://github.com/omegajs-dev/sandbox-brand-omega.git', 'the preludes ran');
    });
  }

  test('a redirected origin is rewritten to the repo GitHub redirects to, and says so in words', () => {
    const root = brandRoot();
    const { calls, lines, seams: injected } = seams({
      origin: `https://github.com/${STALE}.git\n`,
      resolved: { full_name: CURRENT },
    });

    const result = originHeal.run({ brandRoot: root, config: CONFIG, ...injected });

    assert.deepStrictEqual(calls.find((call) => call[0] === 'resolve'), ['resolve', 'Old-Org', 'acme-omega'], 'GitHub is asked about the slug the CHECKOUT carries, and follows its own redirect');
    assert.deepStrictEqual(calls.find((call) => call.includes('set-url')), ['git', '-C', root, 'remote', 'set-url', 'origin', `https://github.com/${CURRENT}.git`]);
    assert.strictEqual(lines.length, 1, 'the heal line, and no drift line: the config owner is where GitHub says it lives');
    assert.match(lines[0], /origin healed from Old-Org\/acme-omega to Acme-Org\/acme-omega/);
    assert.deepStrictEqual(result, { healed: true, from: STALE, to: CURRENT });
  });

  test('the heal keeps the remote\'s own form: an ssh remote stays ssh', () => {
    const root = brandRoot();
    const { calls, seams: injected } = seams({
      origin: `git@github.com:${STALE}.git\n`,
      resolved: { full_name: CURRENT },
    });

    originHeal.run({ brandRoot: root, config: CONFIG, ...injected });

    assert.strictEqual(calls.find((call) => call.includes('set-url')).at(-1), `git@github.com:${CURRENT}.git`);
  });

  test('a converged origin is a silent no-op: GitHub answers the slug it was asked about', () => {
    const { calls, lines, seams: injected } = seams({
      origin: `https://github.com/${CURRENT}.git\n`,
      // GitHub's own comparison is case-insensitive, and so is this one.
      resolved: { full_name: 'acme-org/Acme-Omega' },
    });

    const result = originHeal.run({ brandRoot: brandRoot(), config: CONFIG, ...injected });

    assert.deepStrictEqual(lines, [], 'nothing is printed');
    assert.deepStrictEqual(calls.filter((call) => call.includes('set-url')), [], 'the remote is left alone');
    assert.deepStrictEqual(result, { healed: false, reason: 'converged' });
  });

  test('no config at all: the heal is GitHub\'s answer, config or no config', () => {
    // A brand root with a `.git` and no `config/omega.json5` anywhere: the lazy
    // load fails, which costs the drift check and nothing else.
    const root = brandRoot();
    const { calls, lines, seams: injected } = seams({
      origin: `https://github.com/${STALE}.git\n`,
      resolved: { full_name: CURRENT },
    });

    const result = originHeal.run({ brandRoot: root, ...injected });

    assert.strictEqual(calls.find((call) => call.includes('set-url')).at(-1), `https://github.com/${CURRENT}.git`);
    assert.strictEqual(lines.length, 1);
    assert.match(lines[0], /origin healed from/);
    assert.deepStrictEqual(result, { healed: true, from: STALE, to: CURRENT });
  });

  test('no repo block: the heal still runs, and nothing can drift from an owner nobody typed', () => {
    const { calls, lines, seams: injected } = seams({
      origin: `https://github.com/${STALE}.git\n`,
      resolved: { full_name: CURRENT },
    });

    originHeal.run({ brandRoot: brandRoot(), config: { brand: { id: 'acme' } }, ...injected });

    assert.strictEqual(calls.find((call) => call.includes('set-url')).at(-1), `https://github.com/${CURRENT}.git`);
    assert.strictEqual(lines.length, 1);
    assert.match(lines[0], /origin healed from/);
  });

  test('drift: an origin GitHub serves under another owner than the derived source repo is stated, never rewritten', () => {
    const { calls, lines, seams: injected } = seams({
      origin: `https://github.com/${CURRENT}.git\n`,
      resolved: { full_name: CURRENT },
    });

    const result = originHeal.run({
      brandRoot: brandRoot(),
      config: { brand: { id: 'acme' }, repo: { provider: 'github', owner: 'Other-Org' } },
      ...injected,
    });

    assert.deepStrictEqual(calls.filter((call) => call.includes('set-url')), [], 'the remote is right: it is the config that is wrong');
    assert.deepStrictEqual(lines, ['omega: origin is Acme-Org/acme-omega but config derives Other-Org/acme-omega: fix repo.owner in config/omega.json5 or move the repo']);
    assert.deepStrictEqual(result, { healed: false, reason: 'converged', drift: { origin: CURRENT, derived: 'Other-Org/acme-omega' } });
  });

  test('drift: a RENAME is drift too, the whole slug compared, not the owner alone', () => {
    // GitHub redirects the old name to the new one under the SAME owner: the
    // heal follows it, and every reader still derives `<brand.id>-omega`.
    const { lines, seams: injected } = seams({
      origin: `https://github.com/${CURRENT}.git\n`,
      resolved: { full_name: 'Acme-Org/acme-site' },
    });

    const result = originHeal.run({ brandRoot: brandRoot(), config: CONFIG, ...injected });

    assert.strictEqual(lines.length, 2);
    assert.match(lines[0], /origin healed from Acme-Org\/acme-omega to Acme-Org\/acme-site/);
    assert.strictEqual(lines[1], 'omega: origin is Acme-Org/acme-site but config derives Acme-Org/acme-omega: fix repo.owner in config/omega.json5 or move the repo');
    assert.deepStrictEqual(result.drift, { origin: 'Acme-Org/acme-site', derived: CURRENT });
  });

  test('a heal and a drift are two lines, the heal first', () => {
    const { lines, seams: injected } = seams({
      origin: `https://github.com/${STALE}.git\n`,
      resolved: { full_name: CURRENT },
    });

    const result = originHeal.run({
      brandRoot: brandRoot(),
      config: { brand: { id: 'acme' }, repo: { provider: 'github', owner: 'Other-Org' } },
      ...injected,
    });

    assert.strictEqual(lines.length, 2);
    assert.match(lines[0], /origin healed from Old-Org\/acme-omega to Acme-Org\/acme-omega/);
    assert.match(lines[1], /origin is Acme-Org\/acme-omega but config derives Other-Org\/acme-omega/);
    assert.deepStrictEqual(result, { healed: true, from: STALE, to: CURRENT, drift: { origin: CURRENT, derived: 'Other-Org/acme-omega' } });
  });

  test('with no injected log, the heal and the drift lines go to stderr, never stdout', (t) => {
    const { seams: injected } = seams({
      origin: `https://github.com/${STALE}.git\n`,
      resolved: { full_name: CURRENT },
    });
    delete injected.log;
    const out = captureConsole(t, ['log']);
    const err = captureConsole(t, ['error']);

    originHeal.run({
      brandRoot: brandRoot(),
      config: { brand: { id: 'acme' }, repo: { provider: 'github', owner: 'Other-Org' } },
      ...injected,
    });

    assert.deepStrictEqual(out, [], 'a verb\'s stdout carries none of the prelude');
    assert.strictEqual(err.length, 2);
    assert.match(err[0], /origin healed from Old-Org\/acme-omega to Acme-Org\/acme-omega/);
    assert.match(err[1], /config derives Other-Org\/acme-omega/);
  });

  test('a repo GitHub does not have is left alone, silently', () => {
    const { calls, lines, seams: injected } = seams({
      origin: `https://github.com/${STALE}.git\n`,
      resolved: null,
    });

    originHeal.run({ brandRoot: brandRoot(), config: CONFIG, ...injected });

    assert.deepStrictEqual(lines, []);
    assert.deepStrictEqual(calls.filter((call) => call.includes('set-url')), [], 'a slug that resolves to nothing is not a heal');
  });

  test('offline is a no-op: a failing GitHub read never stops a verb', () => {
    const { calls, lines, seams: injected } = seams({
      origin: `https://github.com/${STALE}.git\n`,
      resolved: new Error('gh api repos/Old-Org/acme-omega failed: network is unreachable'),
    });

    originHeal.run({ brandRoot: brandRoot(), config: CONFIG, ...injected });

    assert.deepStrictEqual(lines, []);
    assert.deepStrictEqual(calls.filter((call) => call.includes('set-url')), []);
  });

  test('no `.git` at the brand root: no git call, so the heal can never reach an enclosing repo', () => {
    const dir = mkTmp('omega-prelude-nogit-');
    const { calls, lines, seams: injected } = seams({ origin: `https://github.com/${STALE}.git\n` });

    originHeal.run({ brandRoot: dir, config: CONFIG, ...injected });

    assert.deepStrictEqual(calls, [], 'a brand nested in someone else\'s repo is never touched, and GitHub is never asked');
    assert.deepStrictEqual(lines, []);
  });

  test('no brand root at all is a no-op', () => {
    const { calls, seams: injected } = seams({ origin: `https://github.com/${STALE}.git\n` });

    originHeal.run({ brandRoot: null, config: CONFIG, ...injected });

    assert.deepStrictEqual(calls, []);
  });

  test('a repo with no origin remote is a no-op', () => {
    const { calls, lines, seams: injected } = seams({ origin: new Error('error: No such remote \'origin\'') });

    originHeal.run({ brandRoot: brandRoot(), config: CONFIG, ...injected });

    assert.deepStrictEqual(lines, []);
    assert.deepStrictEqual(calls.filter((call) => call[0] === 'resolve'), [], 'no remote, nothing to resolve');
  });

  test('a non-GitHub origin is left alone', () => {
    const { calls, lines, seams: injected } = seams({ origin: `git@gitlab.com:${STALE}.git\n` });

    originHeal.run({ brandRoot: brandRoot(), config: CONFIG, ...injected });

    assert.deepStrictEqual(lines, []);
    assert.deepStrictEqual(calls.filter((call) => call.includes('set-url')), []);
  });

  // ---- Integration: one real CLI boot, one real git repo
  test('a real CLI boot heals a redirected origin before the verb runs', () => {
    const { dir, boot } = redirectedBrand();

    const first = boot(['version']);

    assert.strictEqual(first.status, 0, `the verb ran: ${describeRun(first)}`);
    assert.match(first.stderr, /origin healed from Old-Org\/sandbox-brand-omega to omegajs-dev\/sandbox-brand-omega/);
    assert.match(first.stdout, /@omega\.js\/manager v/, 'the verb itself still ran');
    assert.doesNotMatch(first.stdout, /origin healed/, 'the heal never lands on the verb\'s stdout');
    assert.doesNotMatch(first.stderr, /config derives/, 'the config derives the repo GitHub serves it from');
    assert.strictEqual(runOk('git', ['-C', dir, 'remote', 'get-url', 'origin']).trim(), 'https://github.com/omegajs-dev/sandbox-brand-omega.git');

    // A converged brand: the second boot mutates nothing and says nothing, which
    // is what makes the durable reconciler's walk report zero mutations.
    const second = boot(['version']);

    assert.strictEqual(second.status, 0, describeRun(second));
    assert.doesNotMatch(second.stderr, /origin healed/);
    assert.doesNotMatch(second.stderr, /config derives/);
    assert.strictEqual(runOk('git', ['-C', dir, 'remote', 'get-url', 'origin']).trim(), 'https://github.com/omegajs-dev/sandbox-brand-omega.git');
  });

  test('the machine\'s brand list is the verb\'s to write: a dry run of a brand with an origin leaves it alone, and the run itself writes it', () => {
    const { dir, boot } = redirectedBrand();
    const isWritten = () => fs.existsSync(path.join(dir, '.omega-home', 'brands.json'));

    const dry = boot(['bump', 'patch', '--dry-run']);

    assert.strictEqual(dry.status, 0, describeRun(dry));
    assert.match(dry.stderr, /origin healed/, 'the premise: GitHub answered');
    assert.strictEqual(isWritten(), false);

    const real = boot(['bump', 'patch']);

    assert.strictEqual(real.status, 0, describeRun(real));
    assert.strictEqual(isWritten(), true);
  });

  test('a real CLI boot of a bare migrate leaves a redirected origin alone, and migrate --execute heals it', () => {
    const { dir, boot } = redirectedBrand();
    const origin = () => runOk('git', ['-C', dir, 'remote', 'get-url', 'origin']).trim();

    const report = boot(['migrate']);

    assert.match(report.stdout, /OMEGA migrate:/, `the verb ran: ${describeRun(report)}`);
    assert.doesNotMatch(report.stderr, /origin healed/);
    assert.strictEqual(origin(), 'https://github.com/Old-Org/sandbox-brand-omega.git', 'a report writes nothing, the git remote included');

    const execute = boot(['migrate', '--execute']);

    assert.match(execute.stdout, /OMEGA migrate:/, `the verb ran: ${describeRun(execute)}`);
    assert.match(execute.stderr, /origin healed from Old-Org\/sandbox-brand-omega to omegajs-dev\/sandbox-brand-omega/);
    assert.strictEqual(origin(), 'https://github.com/omegajs-dev/sandbox-brand-omega.git');
  });

  // ---- The newer omega
  for (const packageName of FRAMEWORKS) {
    test(`a ${packageName} target that is behind says so once, on dev and on test, with both versions`, { skip: NO_RECORDED_TOOLS }, async (t) => {
      await Promise.all(['dev', 'test'].map(async (verb) => {
        const run = await startVerb(t, packageName, verb);

        await saidOfOmega(t, run);
        const { status } = await run.ended();

        assert.deepStrictEqual(run.said().toSorted(), [
          VERB_RAN,
          "omega 0.58.0 is out, and this target has 0.57.0. To move every target: npx omega update at the project's root.",
        ], verb);
        assert.strictEqual(status, 3, 'the verb\'s own exit code');
      }));
    });
  }

  test('a breaking omega is named on dev with the command that takes it', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const [line] = await saidOfOmega(t, await startVerb(t, '@omega.js/web', 'dev', { latest: '1.0.0' }));

    assert.ok(line.includes('npx omega update --major'), line);
  });

  test('a deploy says what dev says, with its own words in the middle', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const run = await startVerb(t, '@omega.js/web', 'dev');
    const [onDev] = await saidOfOmega(t, run);
    const lines = [];
    const log = (line) => lines.push(line);

    await runDeployPrecheck({ projectDir: run.dir, options: {}, framework: '@omega.js/web', steps: [], logger: { log, warn: log, error: log }, env: run.env });

    assert.deepStrictEqual(lines.map((line) => line.replace(', which is what this deploy sends out', '')), [onDev]);
    assert.notStrictEqual(lines[0], onDev, 'the deploy says what it sends out');
  });

  // The lookup gives up on such a server by itself, so a verb that waited would run only after that
  test('a server that never answers holds up neither the verb nor its end, and nothing is said', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const server = await silentServer(t);

    const run = await startVerb(t, '@omega.js/web', 'test', { vars: server.setting });
    assert.strictEqual(server.hungUp(), 0, 'the verb ran while the question was still open');
    await t.waitFor(() => assert.ok(server.asked() > 0, 'the server was never asked'), { timeout: SPAWN_TIMEOUT });

    assert.deepStrictEqual(await run.ended(), { status: 3, held: false });
    assert.deepStrictEqual(run.said(), [VERB_RAN]);
  });

  // The npu is let go only once the case is over, so a verb that waited for it would never end here
  for (const [asked, answers] of [['for itself', ''], ['for what it holds back', '--version']]) {
    test(`an npu that hangs, asked ${asked}, holds up neither the verb nor its end, and goes with it`, { skip: NO_RECORDED_TOOLS }, async (t) => {
      const npu = hangingNpu(t, answers);

      const run = await startVerb(t, '@omega.js/web', 'test', { vars: { PATH: npu.PATH } });
      await t.waitFor(() => assert.ok(npu.isAsked(), 'npu was never asked'), { timeout: SPAWN_TIMEOUT });

      assert.deepStrictEqual(await run.ended(), { status: 3, held: false });
      assert.deepStrictEqual(run.said(), [VERB_RAN]);
      await t.waitFor(() => assert.deepStrictEqual(npu.left(), []), { timeout: SPAWN_TIMEOUT });
    });
  }

  // No answer that never came: each breaks a function of omega's own, ahead of all that loads it
  for (const [what, broken] of [['look', 'newerRelease = async'], ['line', 'releaseLine =']]) {
    test(`a fault in omega's own ${what} for a newer omega is said once, and the verb keeps its own exit code`, { skip: NO_RECORDED_TOOLS }, async (t) => {
      const fault = path.join(writeTree({
        'fault.js': `require(${JSON.stringify(UPDATE)}).${broken} () => { throw new TypeError('omega broke here'); };\n`,
      }, 'omega-prelude-fault-'), 'fault.js');

      const run = await startVerb(t, '@omega.js/web', 'dev', { vars: { NODE_OPTIONS: `--require ${fault}` } });
      await saidOfOmega(t, run);
      const { status } = await run.ended();

      const lines = run.said().filter((line) => line !== VERB_RAN);
      assert.strictEqual(lines.length, 1, lines.join('\n'));
      assert.match(lines[0], /omega broke here/);
      assert.strictEqual(status, 3);
    });
  }

  test('a server that refuses, or no network, says nothing and leaves the verb its own exit code', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const empty = await startRegistry({});
    t.after(empty.close);

    await Promise.all([{ npm_config_registry: empty.url }, NO_REGISTRY].map(async (vars) => {
      const run = await startVerb(t, '@omega.js/web', 'dev', { vars });

      assert.strictEqual(await happensWithin(t, () => assert.ok(run.said().length > 1), QUIET), false, run.said().join('\n'));
      assert.strictEqual((await run.ended()).status, 3);
    }));
    assert.ok(empty.requests.length > 0, 'the server was asked');
  });

  // The manager runs `dev` at the brand's root, where each target it starts says its own line
  for (const [what, packageName, verb, world] of [
    ['dev in a target linked to a folder', '@omega.js/web', 'dev', { spec: 'file:../../../omega/packages/web' }],
    ['build', '@omega.js/web', 'build'],
    ['logs', '@omega.js/web', 'logs'],
    ['version', '@omega.js/web', 'version'],
    ['dev at a brand\'s root', '@omega.js/manager', 'dev'],
  ]) {
    test(`${what} asks no server for a newer omega`, { skip: NO_RECORDED_TOOLS }, async (t) => {
      const run = await startVerb(t, packageName, verb, world);

      assert.strictEqual(await happensWithin(t, () => assert.ok(run.asked.length > 0), QUIET), false, run.asked.join('\n'));
      assert.deepStrictEqual(run.said(), [VERB_RAN]);
    });
  }
});
