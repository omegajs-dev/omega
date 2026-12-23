/**
 * Unit tests for src/preludes/: the boot prelude list every verb passes
 * through, right after the freshness guard.
 *
 * Two things are under test, and they are separate on purpose: the RUNNER
 * (which preludes a verb selects, in what order, and what a prelude that stops
 * the run does) and the first PRELUDE's decision (when a redirected `origin` is
 * rewritten and when it is left alone). The prelude's git calls and its one
 * network call are injected, except where a REAL CLI boots against a REAL git
 * repo with only the GitHub read stubbed: once per CLI entry for the order of
 * the boot, and in the integration cases at the bottom.
 */

const assert = require('node:assert/strict');
const { describe, test, mkTmp, run, runOk, writeTree, describeRun, captureConsole, withOrigin } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const JSON5 = require('json5');

const { runPreludes, PRELUDES } = require('../../src/preludes/index.js');
const originHeal = require('../../src/preludes/origin-heal.js');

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
  jetpack.write(path.join(dir, 'package.json'), '{ "name": "sandbox-brand", "private": true }\n');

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

    assert.deepStrictEqual(calls[0].context, { verb: 'build', brandRoot: '/brands/acme', targetDir: '/brands/acme/targets/web', config, env });
    assert.ok(calls[0].context.env === env, 'the very object, so a key a prelude writes reaches the verb');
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
});
